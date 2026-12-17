"""Saca de una canción lo que necesita el overlay de brasas: golpes de bombo, caja, fills de toms
y la energía (volumen) a lo largo del tema. Todo en memoria: no guarda audio en el disco.

Lo usa la app de pedidos (lib/ritmo.mjs): recibe por la entrada estándar el audio en estéreo, float32,
44100 Hz (ffmpeg -f f32le -ac 2 -ar 44100) y escribe UNA línea JSON con el resultado.

Separa la batería con Demucs (htdemucs, usa la GPU si hay) para que la guitarra y la voz no se confundan
con golpes. Si Demucs no está instalado usa la separación de librosa (HPSS), más liviana pero menos precisa.
Hi-hat, shakers y platos se ignoran a propósito (pedido de Rodrigo: solo bombo, caja y fills).
"""
import json, os, sys, time
# un solo hilo: el análisis corre durante el live y no debe quitarle núcleos a OBS (tarda un poco más, da igual)
HILOS = os.environ.get("RITMO_HILOS", "1")
for _v in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMBA_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ[_v] = HILOS
import numpy as np
# pausa entre pasos: después de cada paso descansa PAUSA × lo que tardó (1 = tarda el doble pero usa la mitad del procesador)
PAUSA = float(os.environ.get("RITMO_PAUSA", "1"))

AQUI = os.path.dirname(os.path.abspath(__file__))
# el modelo de Demucs ya está bajado en notas-ritmo-demo/.modelos: se reusa, no se baja otra vez
for _v in ("TORCH_HOME", "HF_HOME"):
    os.environ.setdefault(_v, os.path.join(AQUI, "notas-ritmo-demo", ".modelos"))
os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
if os.path.isdir(os.environ["TORCH_HOME"]):
    os.environ.setdefault("HF_HUB_OFFLINE", "1")   # el modelo ya está bajado: no consultar internet

SR_IN = 44100
SR = 22050
HOP = 256
FPS = 10           # cuadros por segundo de la curva de energía


def separar_bateria(est):
    """est: (2, n) a 44100 Hz. Devuelve (bateria mono a 22050 Hz, la misma a 44100 Hz, nombre del separador)."""
    import librosa
    try:
        import torch
        from demucs.pretrained import get_model
        from demucs.apply import apply_model
    except ImportError:
        mono = librosa.resample(est.mean(0), orig_sr=SR_IN, target_sr=SR)
        perc = librosa.effects.percussive(mono, margin=3.0)
        return perc, librosa.resample(perc, orig_sr=SR, target_sr=SR_IN), "hpss"
    torch.set_num_threads(int(HILOS))
    disp = "cuda" if torch.cuda.is_available() else "cpu"
    modelo = get_model("htdemucs").to(disp).eval()
    wav = torch.from_numpy(est).float()
    media, desv = wav.mean(), wav.std() + 1e-8
    with torch.no_grad():
        stems = apply_model(modelo, ((wav - media) / desv)[None], device=disp, split=True, overlap=0.25)[0]
    drums = (stems[modelo.sources.index("drums")] * desv + media).mean(0).cpu().numpy()
    if disp == "cuda":
        del stems, wav, modelo
        torch.cuda.empty_cache()      # suelta la memoria de video para OBS
    return librosa.resample(drums, orig_sr=SR_IN, target_sr=SR), drums, "demucs-" + disp


def golpes_bateria(y):
    """Bombo, caja y tom por cómo se reparte la energía del golpe en bandas. Fill = racha de 4+ toms/caja en < 1 s."""
    import librosa
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP)) ** 2
    f = librosa.fft_frequencies(sr=SR, n_fft=2048)
    banda = lambda a, b: S[(f >= a) & (f < b)].sum(0)
    grave, cuerpo, medio, agudo = banda(30, 120), banda(120, 500), banda(1000, 5000), banda(6000, 11000)
    oenv = librosa.onset.onset_strength(S=librosa.power_to_db(S[f < 5000]), sr=SR, hop_length=HOP)
    on = librosa.onset.onset_detect(onset_envelope=oenv, sr=SR, hop_length=HOP, delta=0.15, wait=3)
    fuerza = oenv[on] / (oenv.max() + 1e-9)
    g = {"bombo": [], "caja": [], "tom": []}
    for fr, s in zip(on, fuerza):
        if s < 0.12:
            continue                      # golpes chicos: hi-hat, shaker, notas fantasma
        w = slice(fr, fr + 6)             # ~70 ms después del golpe
        L, C, M, A = (float(x[w].mean()) for x in (grave, cuerpo, medio, agudo))
        T = L + C + M + A + 1e-9
        t = round(float(librosa.frames_to_time(fr, sr=SR, hop_length=HOP)), 3)
        if L / T > 0.45:
            g["bombo"].append(t)
        elif M / T > 0.30 and (M + C) / T > 0.5:
            g["caja"].append(t)
        elif C / T > 0.45:
            g["tom"].append(t)
    tt = sorted(g["tom"] + g["caja"])
    fills, i = [], 0
    while i < len(tt):
        j = i
        while j + 1 < len(tt) and tt[j + 1] - tt[i] < 1.0:
            j += 1
        if j - i >= 3:
            fills.append(tt[i:j + 1]); i = j + 1
        else:
            i += 1
    oenv_b = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    tempo = float(np.atleast_1d(librosa.beat.beat_track(onset_envelope=oenv_b, sr=SR, hop_length=HOP)[0])[0])
    return g["bombo"], g["caja"], g["tom"], fills, tempo


def fills_del_juego(bat44):
    """Fills con el detector del juego de ritmo (notas-ritmo-demo/preparar.py, carril 'Fills'): golpes fuertes
    que se salen del patrón de la canción. Cada golpe de ese carril hace confeti, aunque venga solo; los que
    van seguidos (menos de 0.6 s) se agrupan para que el confeti cruce de izquierda a derecha.
    Devuelve una lista de rachas (cada una, sus tiempos) o None si no se pudo usar."""
    import contextlib, importlib.util
    ruta = os.path.join(AQUI, "notas-ritmo-demo", "preparar.py")
    if not os.path.exists(ruta):
        return None
    try:
        spec = importlib.util.spec_from_file_location("preparar_juego", ruta)
        mod = importlib.util.module_from_spec(spec)
        with contextlib.redirect_stdout(sys.stderr):   # la salida estándar es solo para el JSON
            spec.loader.exec_module(mod)
            simple = mod.run_bateria(None, audio=bat44.astype(np.float32))["simple"]
    except Exception as e:
        print("fills del juego no disponibles:", e, file=sys.stderr)
        return None
    tiempos = sorted(n["t"] for n in simple.get("notes", []) if n.get("lane") == 2)
    rachas, racha = [], []
    for x in tiempos + [float("inf")]:
        if racha and x - racha[-1] >= 0.6:
            rachas.append(racha)
            racha = []
        racha.append(x)
    return rachas


def energia(est):
    """Volumen de la mezcla de 0 a 1 (percentil 98 = 1), FPS valores por segundo."""
    import librosa
    from scipy.ndimage import uniform_filter1d
    mono = est.mean(0)
    hop = SR_IN // FPS
    rms = librosa.feature.rms(y=mono, frame_length=hop * 2, hop_length=hop)[0]
    rms = np.clip(uniform_filter1d(rms, 3) / (np.percentile(rms, 98) + 1e-9), 0, 1)
    return [round(float(v), 2) for v in rms]


def brillo(est):
    """Brillo del sonido de 0 a 1 (centroide espectral): más brillante = brasas más rápidas y doradas."""
    import librosa
    from scipy.ndimage import uniform_filter1d
    mono = librosa.resample(est.mean(0), orig_sr=SR_IN, target_sr=SR)
    hop = SR // FPS
    c = librosa.feature.spectral_centroid(y=mono, sr=SR, n_fft=2048, hop_length=hop)[0]
    c = np.clip((np.log(c + 1) - np.log(800)) / (np.log(5000) - np.log(800)), 0, 1)
    return [round(float(v), 2) for v in uniform_filter1d(c, 5)]


def paso(f, *a):
    """Hace un paso y luego descansa, para que el procesador quede libre a ratos (OBS y Live Studio primero)."""
    t = time.perf_counter()
    r = f(*a)
    if PAUSA > 0:
        time.sleep(min(30.0, (time.perf_counter() - t) * PAUSA))
    return r


def analizar(est):
    t0 = time.perf_counter()
    bat, bat44, separador = paso(separar_bateria, est)
    t_sep = time.perf_counter() - t0
    bombo, caja, tom, fills, tempo = paso(golpes_bateria, bat)
    juego = paso(fills_del_juego, bat44)
    origen_fills = "propio"
    if juego is not None:
        fills, origen_fills = juego, "juego"
    ener = paso(energia, est)
    bril = paso(brillo, est)
    return {"v": 3, "dur": round(est.shape[1] / SR_IN, 2), "tempo": round(tempo, 1), "fps": FPS,
            "bombo": bombo, "caja": caja, "tom": tom, "fills": fills, "energia": ener, "brillo": bril,
            "separador": separador, "fills_de": origen_fills, "seg_separar": round(t_sep, 2), "seg_total": round(time.perf_counter() - t0, 2)}


if __name__ == "__main__":
    try:
        y = np.frombuffer(sys.stdin.buffer.read(), dtype="<f4").astype(np.float32)
        y = y[: len(y) // 2 * 2].reshape(-1, 2).T.copy()
        if y.shape[1] < 5 * SR_IN:
            print(json.dumps({"estado": "audio muy corto"}))
        else:
            print(json.dumps(analizar(y)))
    except Exception as e:
        print(json.dumps({"estado": "error", "error": str(e)[-300:]}, ensure_ascii=False))
