from __future__ import annotations

import argparse
import struct
import wave
from pathlib import Path

import torch
from diffusers import StableAudioPipeline


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--duration", required=True, type=float)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    if not 1 <= args.duration <= 10 or len(args.prompt) > 1000:
        raise SystemExit("Duration must be 1-10 seconds and prompt no longer than 1000 characters.")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.float16 if device == "cuda" else torch.float32
    torch.set_num_threads(max(1, min(torch.get_num_threads(), 8)))
    pipeline = StableAudioPipeline.from_pretrained(
        args.model,
        torch_dtype=dtype,
        local_files_only=True,
    )
    pipeline.to(device)
    with torch.inference_mode():
        result = pipeline(
            args.prompt,
            audio_end_in_s=args.duration,
            num_inference_steps=30,
            guidance_scale=7.0,
        )
    audio = torch.as_tensor(result.audios[0]).float().cpu()
    if audio.ndim == 3 and audio.shape[0] == 1:
        audio = audio.squeeze(0)
    if audio.ndim not in {1, 2} or audio.numel() == 0:
        raise RuntimeError(f"Stable Audio returned an unsupported audio tensor shape: {tuple(audio.shape)}")
    if audio.ndim == 2 and audio.shape[0] not in {1, 2}:
        raise RuntimeError(f"Stable Audio returned an unsupported channel count: {audio.shape[0]}")
    sample_rate = int(pipeline.vae.config.sampling_rate)
    pcm_audio = (audio.clamp(-1, 1) * 32767).to(torch.int16)
    if pcm_audio.ndim == 2:
        pcm_audio = pcm_audio.transpose(0, 1).contiguous()
    pcm = pcm_audio.numpy().tobytes()
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(output), "wb") as target:
        target.setnchannels(audio.shape[0] if audio.ndim == 2 else 1)
        target.setsampwidth(2)
        target.setframerate(sample_rate)
        target.writeframes(pcm)


if __name__ == "__main__":
    main()
