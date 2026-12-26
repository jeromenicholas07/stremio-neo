// Speech to words with their times for subtitle sync: Whisper through
// transformers.js, on the GPU where there is one. Downloaded once, then kept
// in the browser's cache.

import { pipeline, env } from '@huggingface/transformers';

env.useBrowserCache = true;
env.allowLocalModels = false;

// The builds that also give the time of every word; the English-only ones hear
// English better. Without a GPU the base model would take minutes for an
// episode, and tiny is nearly as good.
const ON_GPU = {
    english: 'onnx-community/whisper-base.en_timestamped',
    any: 'onnx-community/whisper-base_timestamped',
    device: 'webgpu',
    // Half precision garbles this model's text.
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
};
const ON_CPU = {
    english: 'onnx-community/whisper-tiny.en_timestamped',
    any: 'onnx-community/whisper-tiny_timestamped',
    device: 'wasm',
    dtype: 'q8',
};
// Half a minute of fast dialogue is about 150. Over music the model repeats
// itself until it is stopped.
const MOST_TOKENS = 224;

// Seconds per step of the model's own clock.
const STEP_SECONDS = 0.02;
const HOP_SAMPLES = 160;

let loaded = null;

async function hasGpu() {
    try {
        return Boolean(navigator.gpu && await navigator.gpu.requestAdapter());
    } catch {
        return false;
    }
}

function load(kind, report) {
    if (loaded && loaded.kind === kind) return loaded.ready;
    const previous = loaded;
    const ready = (async () => {
        if (previous) await previous.ready.then(({ recogniser }) => recogniser.dispose()).catch(() => null);
        const progress_callback = ({ status, progress }) => {
            if (status === 'progress' && typeof progress === 'number') report(Math.round(progress));
        };
        const open = async ({ [kind]: model, device, dtype }) => {
            const recogniser = await pipeline('automatic-speech-recognition', model, { device, dtype, progress_callback });
            return { recogniser, looking: splitAnswers(recogniser.model.sessions.decoder_model_merged) };
        };
        if (!await hasGpu()) return open(ON_CPU);
        try {
            return await open(ON_GPU);
        } catch (error) {
            console.warn('[SubtitleSync] GPU failed, using the CPU:', error && error.message);
            return open(ON_CPU);
        }
    })();
    loaded = { kind, ready };
    ready.catch(() => { if (loaded && loaded.ready === ready) loaded = null; });
    return ready;
}

// The model answers each step with what it was looking at in the audio, seven
// blocks to copy off the GPU for every word: most of the time of a run. So the
// text is written without them, and one more pass over it asks for them all.
function splitAnswers(session) {
    const looks = session.outputNames.filter((name) => name.startsWith('cross_attentions'));
    const words = session.outputNames.filter((name) => !name.startsWith('cross_attentions'));
    const run = session.run.bind(session);
    let wanted = words;
    session.run = (inputs) => run(inputs, wanted);
    return async (pass) => {
        wanted = looks;
        try {
            return await pass();
        } finally {
            wanted = words;
        }
    };
}

async function wordsOf(recogniser, looking, audio, options) {
    const { processor, model, tokenizer } = recogniser;
    const { input_features } = await processor(audio);
    const sequences = await model.generate({ inputs: input_features, max_new_tokens: MOST_TOKENS, ...options });
    const length = sequences.dims[1];
    const looks = await looking(() => model.forward({ input_features, decoder_input_ids: sequences.slice(null, [0, length - 1]) }));
    const { cross_attentions } = model.getAttentions(looks);
    const times = model._extract_token_timestamps(
        { cross_attentions: [cross_attentions], sequences },
        model.generation_config.alignment_heads,
        Math.floor(audio.length / HOP_SAMPLES),
    );
    const [, { chunks }] = tokenizer._decode_asr([{
        stride: [audio.length / 16000, 0, 0],
        tokens: sequences.tolist()[0],
        token_timestamps: times.tolist()[0],
    }], { time_precision: STEP_SECONDS, return_timestamps: 'word', force_full_sequences: false });
    return chunks;
}

// One at a time: the model holds the state of the run it is in.
let queue = Promise.resolve();

async function recognise({ id, audio, language }) {
    const english = language === 'en';
    const { recogniser, looking } = await load(english ? 'english' : 'any', (percent) => self.postMessage({ id, type: 'download', percent }));
    self.postMessage({ id, type: 'loaded' });
    const chunks = await wordsOf(recogniser, looking, audio, english ? {} : { language, task: 'transcribe' });
    return (chunks || [])
        .filter(({ timestamp }) => timestamp && timestamp[0] !== null && timestamp[1] !== null)
        .map(({ text, timestamp }) => ({ text: text.trim(), start: timestamp[0], end: timestamp[1] }));
}

self.addEventListener('message', ({ data }) => {
    queue = queue.then(async () => {
        try {
            self.postMessage({ id: data.id, type: 'words', words: await recognise(data) });
        } catch (error) {
            self.postMessage({ id: data.id, type: 'error', error: (error && error.message) || String(error) });
        }
    });
});
