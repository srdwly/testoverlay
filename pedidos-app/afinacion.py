"""Mide cuánto se aparta una canción del La = 440 Hz (en cents; 100 cents = un semitono).

Lo usa la app de pedidos: recibe por la entrada estándar el audio en mono, float32, 22050 Hz
(ffmpeg -f f32le -ac 1 -ar 22050) y escribe una línea JSON con el resultado.
Necesita librosa (pip install librosa). Mismo método que medir_afinacion de notas-ritmo-demo/preparar.py,
pero sin Demucs: separa la parte armónica con HPSS (más liviano) para que la batería no moleste.
Solo se sabe el desvío dentro de ±50 cents: un semitono exacto abajo se ve como 440."""
import json, os, sys, time
# un solo hilo: corre durante el live y no debe quitarle núcleos a OBS ni a Live Studio
for _v in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMBA_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ[_v] = os.environ.get("RITMO_HILOS", "1")
import numpy as np

SR = 22050


def medir(y, sr=SR, tramo=30.0):
    import librosa
    t0 = time.perf_counter()
    y = librosa.effects.harmonic(y, margin=3.0)
    nfft, hop = 8192, 2048
    P, M = [], []
    bloque = int(tramo * sr)
    for k in range(0, len(y), bloque):
        seg = y[k:k + bloque]
        if len(seg) < 5 * sr:
            continue
        p, m = librosa.piptrack(y=seg, sr=sr, n_fft=nfft, hop_length=hop, fmin=80, fmax=2000, threshold=0.1)
        ok = p > 0
        P.append(p[ok])
        M.append(m[ok])
    if not P or sum(len(p) for p in P) < 50:
        return {"cents": None, "estado": "no se puede medir", "seconds": round(time.perf_counter() - t0, 2)}

    def resumen(p, m):
        c = 1200 * np.log2(p / 440.0)
        z = (m * np.exp(2j * np.pi * c / 100)).sum() / (m.sum() + 1e-9)
        r = float(min(1.0, abs(z)))
        return float(np.angle(z) * 100 / (2 * np.pi)), r

    cents, r = resumen(np.concatenate(P), np.concatenate(M))
    tramos = []
    for p, m in zip(P, M):
        if len(p) >= 50:
            c, rt = resumen(p, m)
            if rt > 0.15:
                tramos.append(round(cents + (c - cents + 50) % 100 - 50, 1))
    variacion = round(max(tramos) - min(tramos), 1) if tramos else None
    if r < 0.2:
        estado = "no se puede medir con confianza"
    elif variacion is not None and variacion > 15:
        estado = "cambia durante la canción"
    elif abs(cents) <= 5:
        estado = "afinada a 440"
    else:
        estado = "afinada en otra referencia"
    return {"cents": round(cents, 1), "la_hz": round(440 * 2 ** (cents / 1200), 1), "confianza": round(r, 2),
            "tramos": tramos, "variacion": variacion, "estado": estado, "seconds": round(time.perf_counter() - t0, 2)}


if __name__ == "__main__":
    try:
        y = np.frombuffer(sys.stdin.buffer.read(), dtype="<f4").astype(np.float32)
        print(json.dumps(medir(y) if len(y) > 5 * SR else {"cents": None, "estado": "audio muy corto"}, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"cents": None, "estado": "error", "error": str(e)}, ensure_ascii=False))
