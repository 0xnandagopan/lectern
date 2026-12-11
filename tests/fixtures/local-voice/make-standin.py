"""Writes a tiny stand-in for the built-in voice's model (Supertonic 2).

The four ONNX files have Supertonic's input and output names, so the real
worker, ONNX Runtime and engine code run in the e2e tests, but they hold a
few hundred bytes of arithmetic instead of 70 MB of weights:

- duration_predictor: 0.06 s per input character.
- text_encoder: the text ids as floats.
- vector_estimator: halves the noisy latent (a stand-in for denoising).
- vocoder: a 220 Hz tone as long as the latent asks for.

Run from the repo root (needs `pip install onnx numpy`):

    python tests/fixtures/local-voice/make-standin.py

The output is committed, so tests don't need Python.
"""
import json
import os

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

OUT = os.path.join(os.path.dirname(__file__), "standin")
SAMPLE_RATE = 44100
BASE_CHUNK = 512
COMPRESS = 6
LATENT_DIM = 24
STYLE_TTL = [1, 2, 4]
STYLE_DP = [1, 2, 2]


def save(graph, name):
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    onnx.save(model, os.path.join(OUT, "onnx", name))


def f32(name, shape):
    return helper.make_tensor_value_info(name, TensorProto.FLOAT, shape)


def i64(name, shape):
    return helper.make_tensor_value_info(name, TensorProto.INT64, shape)


def const(name, value, dtype=np.float32):
    return numpy_helper.from_array(np.array(value, dtype=dtype), name)


def duration_predictor():
    nodes = [
        helper.make_node("ReduceSum", ["text_mask", "axes"], ["count"], keepdims=0),
        helper.make_node("Mul", ["count", "per_char"], ["scaled"]),
        helper.make_node("Reshape", ["scaled", "shape1"], ["duration"]),
    ]
    graph = helper.make_graph(
        nodes,
        "duration_predictor",
        [i64("text_ids", [1, "n"]), f32("style_dp", STYLE_DP), f32("text_mask", [1, 1, "n"])],
        [f32("duration", [1])],
        [const("axes", [1, 2], np.int64), const("per_char", 0.06), const("shape1", [1], np.int64)],
    )
    save(graph, "duration_predictor.onnx")


def text_encoder():
    nodes = [
        helper.make_node("Cast", ["text_ids"], ["ids"], to=TensorProto.FLOAT),
        helper.make_node("Unsqueeze", ["ids", "axis1"], ["text_emb"]),
    ]
    graph = helper.make_graph(
        nodes,
        "text_encoder",
        [i64("text_ids", [1, "n"]), f32("style_ttl", STYLE_TTL), f32("text_mask", [1, 1, "n"])],
        [f32("text_emb", [1, 1, "n"])],
        [const("axis1", [1], np.int64)],
    )
    save(graph, "text_encoder.onnx")


def vector_estimator():
    nodes = [helper.make_node("Mul", ["noisy_latent", "half"], ["denoised_latent"])]
    graph = helper.make_graph(
        nodes,
        "vector_estimator",
        [
            f32("noisy_latent", [1, LATENT_DIM * COMPRESS, "t"]),
            f32("text_emb", [1, 1, "n"]),
            f32("style_ttl", STYLE_TTL),
            f32("latent_mask", [1, 1, "t"]),
            f32("text_mask", [1, 1, "n"]),
            f32("current_step", [1]),
            f32("total_step", [1]),
        ],
        [f32("denoised_latent", [1, LATENT_DIM * COMPRESS, "t"])],
        [const("half", 0.5)],
    )
    save(graph, "vector_estimator.onnx")


def vocoder():
    chunk = BASE_CHUNK * COMPRESS
    tone = (0.2 * np.sin(2 * np.pi * 220 * np.arange(chunk) / SAMPLE_RATE)).astype(np.float32)
    nodes = [
        # [1, C, t] -> t -> one tone chunk per latent frame.
        helper.make_node("Shape", ["latent"], ["shape"]),
        helper.make_node("Slice", ["shape", "two", "three"], ["frames"]),
        helper.make_node("Concat", ["frames", "one"], ["reps"], axis=0),
        helper.make_node("Tile", ["tone", "reps"], ["tiled"]),
        helper.make_node("Reshape", ["tiled", "flat"], ["wav_tts"]),
    ]
    graph = helper.make_graph(
        nodes,
        "vocoder",
        [f32("latent", [1, LATENT_DIM * COMPRESS, "t"])],
        [f32("wav_tts", [1, "samples"])],
        [
            numpy_helper.from_array(tone.reshape(1, chunk), "tone"),
            const("two", [2], np.int64),
            const("three", [3], np.int64),
            const("one", [1], np.int64),
            const("flat", [1, -1], np.int64),
        ],
    )
    save(graph, "vocoder.onnx")


def configs():
    config = {
        "ae": {"sample_rate": SAMPLE_RATE, "base_chunk_size": BASE_CHUNK},
        "ttl": {"latent_dim": LATENT_DIM, "chunk_compress_factor": COMPRESS},
    }
    with open(os.path.join(OUT, "tts.json"), "w") as f:
        json.dump(config, f)
    # Code point -> id for the first 512 code points (enough for test text).
    with open(os.path.join(OUT, "unicode_indexer.json"), "w") as f:
        json.dump(list(range(512)), f)
    os.makedirs(os.path.join(OUT, "voice_styles"), exist_ok=True)
    for voice in ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"]:
        style = {
            "style_ttl": {"dims": STYLE_TTL, "data": np.zeros(STYLE_TTL).tolist()},
            "style_dp": {"dims": STYLE_DP, "data": np.zeros(STYLE_DP).tolist()},
        }
        with open(os.path.join(OUT, "voice_styles", f"{voice}.json"), "w") as f:
            json.dump(style, f)


if __name__ == "__main__":
    os.makedirs(os.path.join(OUT, "onnx"), exist_ok=True)
    duration_predictor()
    text_encoder()
    vector_estimator()
    vocoder()
    configs()
    print("wrote", OUT)
