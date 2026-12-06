/* =====================================
   KUPI Melody
   2026-12-06 Ver.01

   ・3種類の音階
   ・自由演奏
   ・共同旋律制作
   ・音階変換
   ・テンポ変更
   ・Firebase通信
===================================== */

import { auth, db, ready } from "./connect.js";

import {
  ref,
  onValue,
  runTransaction
} from
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";


// =====================================
// 1. 基本設定
// =====================================

const TEACHER =
  new URLSearchParams(location.search)
    .get("teacher") === "1";

const SCALES = [

  {
    name: "A",
    midi: [60, 62, 64, 67, 69, 72],
    labels: ["ド", "レ", "ミ", "ソ", "ラ", "ド"]
  },

  {
    name: "B",
    midi: [60, 64, 65, 67, 71, 72],
    labels: ["ド", "ミ", "ファ", "ソ", "シ", "ド"]
  },

  {
    name: "C",
    midi: [60, 62, 63, 66, 67, 72],
    labels: ["ド", "レ", "ミ♭", "ファ♯", "ソ", "ド"]
  }

];

const COLORS = [

  "#c4d5e4",
  "#c7dedb",
  "#d7e2c2",
  "#e9dfb9",
  "#ead2bf",
  "#dfcbdc"

];

const $ = id => document.getElementById(id);

const roomRef = ref(db, "melodyRoom");

let selectedScale = 0;

let room = {
  mode: "free",
  scale: 0,
  target: 12,
  round: "",
  notes: []
};

let networkReady = false;
let connected = false;
let sending = false;
let playing = false;
let playingColumn = -1;


// =====================================
// 2. Web Audio
// =====================================

let audioContext = null;
let masterGain = null;
let muteGain = null;
let audioMuted = false;

const activeVoices = new Set();
const noteBuffers = new Map();
const MAX_VOICES = 3;

let playbackTimers = [];
let playbackVersion = 0;


function midiToFrequency(midi) {

  return 440 * Math.pow(2, (midi - 69) / 12);

}


// 倍音数を制限した三角波

function triangle(phase) {

  let result = 0;

  for (let h = 1; h <= 9; h += 2) {

    const sign =
      ((h - 1) / 2) % 2 === 0 ? 1 : -1;

    result += sign * Math.sin(h * phase) / (h * h);

  }

  return result * 8 / (Math.PI * Math.PI);

}


// 音源バッファを生成

function createNoteBuffer(midi) {

  if (noteBuffers.has(midi)) {

    return noteBuffers.get(midi);

  }

  const sampleRate = audioContext.sampleRate;
  const duration = 1.5;

  const buffer = audioContext.createBuffer(
    1,
    Math.ceil(sampleRate * duration),
    sampleRate
  );

  const samples = buffer.getChannelData(0);
  const frequency = midiToFrequency(midi);

  let peak = 0;

  for (let i = 0; i < samples.length; i++) {

    const t = i / sampleRate;
    const phase = 2 * Math.PI * frequency * t;

    const main = triangle(phase);
    const detuned = triangle(phase * 1.003);
    const harmonic = Math.sin(phase * 2);

    const sample =
      main + 0.6 * detuned + 0.12 * harmonic;

    samples[i] = sample;

    peak = Math.max(peak, Math.abs(sample));

  }

  const normalization = peak > 0 ? 0.8 / peak : 1;

  for (let i = 0; i < samples.length; i++) {

    samples[i] *= normalization;

  }

  noteBuffers.set(midi, buffer);

  return buffer;

}


// 音量

function updateVolume() {

  const dbValue = Number($("volume").value);

  $("volumeValue").textContent = dbValue + " dB";

  if (!audioContext || !masterGain) return;

  const gain = Math.min(
    1,
    Math.pow(10, (dbValue + 12) / 20)
  );

  masterGain.gain.setTargetAtTime(
    gain,
    audioContext.currentTime,
    0.02
  );

}


// AudioContextの準備

async function initAudio() {

  try {

    if (!audioContext) {

      const AudioContextClass =
        window.AudioContext ||
        window.webkitAudioContext;

      if (!AudioContextClass) {

        throw new Error("Web Audio unavailable");

      }

      audioContext = new AudioContextClass();

      masterGain = audioContext.createGain();
      muteGain = audioContext.createGain();

      const highpass = audioContext.createBiquadFilter();

      highpass.type = "highpass";
      highpass.frequency.value = 500;
      highpass.Q.value = 0.707;

      const lowpass = audioContext.createBiquadFilter();

      lowpass.type = "lowpass";
      lowpass.frequency.value = 2600;
      lowpass.Q.value = 0.707;

      const makeup = audioContext.createGain();

      makeup.gain.value = 1.4;

      masterGain.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(makeup);
      makeup.connect(muteGain);
      muteGain.connect(audioContext.destination);

      muteGain.gain.value = audioMuted ? 0 : 1;

      updateVolume();

    }

    if (audioContext.state !== "running") {

      await audioContext.resume();

    }

    if (audioContext.state !== "running") {

      return false;

    }

    $("audioStart").textContent = "♪ じゅんび OK";

    return true;

  } catch (error) {

    console.error(error);

    $("audioStart").textContent = "もういちど おしてね";

    return false;

  }

}


// 発音中の音を安全に停止

function releaseVoice(voice) {

  if (!audioContext || voice.stopping) return;

  voice.stopping = true;

  const now = audioContext.currentTime;

  voice.fade.gain.cancelScheduledValues(now);

  voice.fade.gain.setTargetAtTime(
    0,
    now,
    0.008
  );

  try {

    voice.source.stop(now + 0.045);

  } catch (error) {

    // すでに停止している場合

  }

}


// 単音を鳴らす

function playNote(midi, duration = 1.15) {

  if (!audioContext ||
      audioContext.state !== "running" ||
      audioMuted) return;

  const liveVoices =
    [...activeVoices].filter(v => !v.stopping);

  if (liveVoices.length >= MAX_VOICES) {

    releaseVoice(liveVoices[0]);

  }

  const source = audioContext.createBufferSource();
  const envelope = audioContext.createGain();
  const fade = audioContext.createGain();

  source.buffer = createNoteBuffer(midi);

  source.connect(envelope);
  envelope.connect(fade);
  fade.connect(masterGain);

  const now = audioContext.currentTime + 0.01;

  const length = Math.max(
    0.25,
    Math.min(duration, 1.4)
  );

  const attack = 0.012;
  const decay = Math.min(0.18, length * 0.3);

  envelope.gain.setValueAtTime(0.0001, now);

  envelope.gain.linearRampToValueAtTime(
    0.48,
    now + attack
  );

  envelope.gain.exponentialRampToValueAtTime(
    0.20,
    now + attack + decay
  );

  envelope.gain.exponentialRampToValueAtTime(
    0.0001,
    now + length
  );

  fade.gain.value = 1;

  const voice = {
    source,
    envelope,
    fade,
    stopping: false
  };

  activeVoices.add(voice);

  source.onended = () => {

    activeVoices.delete(voice);

    source.disconnect();
    envelope.disconnect();
    fade.disconnect();

  };

  source.start(now);
  source.stop(now + length + 0.02);

}


// 全発音停止

function stopAllSound() {

  activeVoices.forEach(releaseVoice);

}


// ミュート

function toggleMute() {

  audioMuted = !audioMuted;

  if (muteGain && audioContext) {

    muteGain.gain.setTargetAtTime(
      audioMuted ? 0 : 1,
      audioContext.currentTime,
      0.015
    );

  }

  if (audioMuted) stopAllSound();

  $("muteSound").textContent =
    audioMuted ? "おとを だす" : "おとを けす";

  $("muteSound").classList.toggle(
    "muted",
    audioMuted
  );

}


// =====================================
// 3. Firebaseのデータ
// =====================================

function normalizeRoom(value) {

  const data = value || {};

  return {

    mode: ["free", "collect", "finished"]
      .includes(data.mode)
        ? data.mode : "free",

    scale: [0, 1, 2].includes(data.scale)
      ? data.scale : 0,

    target: Math.min(
      24,
      Math.max(1, Number(data.target) || 12)
    ),

    round: data.round || "",

    notes: Array.isArray(data.notes)
      ? data.notes.filter(n =>
          n &&
          Number.isInteger(n.index) &&
          n.index >= 0 &&
          n.index < 6
        )
      : []

  };

}


function makeRoundId() {

  if (globalThis.crypto?.randomUUID) {

    return crypto.randomUUID();

  }

  return Date.now().toString(36) +
    Math.random().toString(36).slice(2);

}


function getUID() {

  return auth.currentUser?.uid || null;

}


function alreadySubmitted() {

  const uid = getUID();

  return !!uid &&
    room.notes.some(note => note.uid === uid);

}


async function updateRoom(mutator) {

  if (!networkReady || !connected) {

    $("instruction").textContent =
      "つうしんを かくにんしています";

    return null;

  }

  try {

    return await runTransaction(

      roomRef,

      previous => {

        const state = normalizeRoom(previous);

        return mutator(state);

      },

      { applyLocally: false }

    );

  } catch (error) {

    console.error("Melody transaction error:", error);

    $("instruction").textContent =
      "つうしん エラー";

    return null;

  }

}


// =====================================
// 4. 音階の切り替え
// =====================================

async function changeScale(index) {

  if (playing || sending) return;

  if (!TEACHER && room.mode !== "free") {

    return;

  }

  selectedScale = index;

  stopAllSound();

  renderAll();

  if (TEACHER) {

    await updateRoom(state => ({

      ...state,
      scale: index

    }));

  }

}


// =====================================
// 5. 参加者の演奏
// =====================================

async function handleNote(index) {

  if (playing || sending) return;

  if (
    !TEACHER &&
    room.mode === "collect" &&
    alreadySubmitted()
  ) {

    return;

  }

  if (!TEACHER && room.mode === "finished") {

    return;

  }

  const modeAtTap = room.mode;
  const roundAtTap = room.round;
  const scaleAtTap = selectedScale;

  sending = true;

  try {

    // 音を消した状態でも登録できる

    if (!audioMuted) {

      await initAudio();

    }

    flashNote(index);

    playNote(
      SCALES[scaleAtTap].midi[index]
    );

    // 自由演奏では音を記録しない

    if (modeAtTap !== "collect") {

      return;

    }

    const uid = getUID();

    if (!uid) return;

    const result = await updateRoom(state => {

      if (state.mode !== "collect") return;

      if (state.round !== roundAtTap) return;

      if (state.notes.length >= state.target) return;

      // 参加者は一端末につき一音

      if (
        !TEACHER &&
        state.notes.some(n => n.uid === uid)
      ) {

        return;

      }

      // 教員画面からの代理入力も可能

      const notes = [

        ...state.notes,

        {
          index,
          uid
        }

      ];

      return {

        ...state,

        notes,

        mode:
          notes.length >= state.target
            ? "finished"
            : "collect"

      };

    });

    if (!result?.committed) {

      renderAll();

    }

  } finally {

    sending = false;

    renderAll();

  }

}


// =====================================
// 6. キーボードの描画
// =====================================

function renderKeyboard() {

  const keyboard = $("keyboard");

  keyboard.replaceChildren();

  const scale = SCALES[selectedScale];

  const locked =

    !TEACHER && (

      room.mode === "finished" ||

      (
        room.mode === "collect" &&
        (
          alreadySubmitted() ||
          sending ||
          !connected ||
          !networkReady
        )
      )

    );

  scale.labels.forEach((label, index) => {

    const button = document.createElement("button");

    button.className = "note-button";

    button.dataset.index = index;

    button.style.setProperty(
      "--note-color",
      COLORS[index]
    );

    button.disabled =
      locked || playing;

    const name = document.createElement("span");

    name.className = "note-name";

    name.textContent = label;

    button.appendChild(name);

    if (index === 5) {

      const detail = document.createElement("span");

      detail.className = "note-detail";

      detail.textContent = "たかい";

      button.appendChild(detail);

    }

    button.addEventListener(
      "click",
      () => handleNote(index)
    );

    keyboard.appendChild(button);

  });

}


// 押したボタンを光らせる

let flashIndex = -1;
let flashTimer = null;

function flashNote(index) {

  flashIndex = index;

  updateNoteHighlight();

  clearTimeout(flashTimer);

  flashTimer = setTimeout(() => {

    flashIndex = -1;

    updateNoteHighlight();

  }, 180);

}

function updateNoteHighlight() {

  document.querySelectorAll(".note-button")
    .forEach(button => {

      button.classList.toggle(
        "pressed",
        Number(button.dataset.index) === flashIndex
      );

    });

}


// =====================================
// 7. 投影用の旋律表示
// =====================================

function renderGrid() {

  if (!TEACHER) return;

  const grid = $("melodyGrid");

  grid.replaceChildren();

  const columns = room.target;

  grid.style.setProperty("--columns", columns);

  const labels = SCALES[selectedScale].labels;

  for (let row = 5; row >= 0; row--) {

    const label = document.createElement("div");

    label.className = "grid-label";

    label.textContent =
      row === 5 ? labels[row] + "↑" : labels[row];

    grid.appendChild(label);

    for (let column = 0; column < columns; column++) {

      const cell = document.createElement("div");

      cell.className = "grid-cell";

      cell.dataset.column = column;

      cell.dataset.row = row;

      cell.style.setProperty(
        "--cell-color",
        COLORS[row]
      );

      const note = room.notes[column];

      if (note && note.index === row) {

        cell.classList.add("selected");

      }

      if (
        room.mode === "collect" &&
        column === room.notes.length
      ) {

        cell.classList.add("next-column");

      }

      if (column === playingColumn) {

        cell.classList.add("playing");

      }

      grid.appendChild(cell);

    }

  }

  const empty = document.createElement("div");

  grid.appendChild(empty);

  for (let column = 0; column < columns; column++) {

    const number = document.createElement("div");

    number.className = "grid-number";

    number.textContent = column + 1;

    grid.appendChild(number);

  }

  $("progress").textContent =

    room.notes.length + " / " + room.target;

}


// =====================================
// 8. 共同制作の操作
// =====================================

async function startCollection() {

  if (!TEACHER) return;

  if (
    room.notes.length > 0 &&
    !confirm("今の旋律を消して、新しく作りますか？")
  ) return;

  stopPlayback();

  const target = Math.max(

    1,

    Math.min(
      24,
      Math.round(
        Number($("participantCount").value) || 12
      )
    )

  );

  const round = makeRoundId();

  const scale = selectedScale;

  await updateRoom(() => ({

    mode: "collect",

    scale,

    target,

    round,

    notes: []

  }));

}


async function finishCollection() {

  if (!TEACHER) return;

  await updateRoom(state => ({

    ...state,

    mode: "finished"

  }));

}


async function setFreeMode() {

  if (!TEACHER) return;

  stopPlayback();

  await updateRoom(state => ({

    ...state,

    mode: "free"

  }));

}


// 最後の一音を取り消す

async function undoLastNote() {

  if (!TEACHER) return;

  stopPlayback();

  await updateRoom(state => ({

    ...state,

    notes: state.notes.slice(0, -1),

    mode: "collect"

  }));

}


// 旋律を初期化

async function resetMelody() {

  if (!TEACHER) return;

  if (
    room.notes.length &&
    !confirm("旋律を消しますか？")
  ) return;

  stopPlayback();

  const round = makeRoundId();

  await updateRoom(state => ({

    ...state,

    mode: "free",

    round,

    notes: []

  }));

}


// =====================================
// 9. 完成した旋律の再生
// =====================================

function highlightColumn(column) {

  playingColumn = column;

  document.querySelectorAll(".grid-cell")
    .forEach(cell => {

      cell.classList.toggle(

        "playing",

        Number(cell.dataset.column) === column

      );

    });

}


function stopPlayback() {

  playbackVersion++;

  playbackTimers.forEach(clearTimeout);

  playbackTimers = [];

  playing = false;

  highlightColumn(-1);

  stopAllSound();

  if (TEACHER) {

    $("playMelody").textContent = "▶ さいせい";

  }

  renderAll();

}


async function playMelody() {

  if (!TEACHER || !room.notes.length) return;

  if (playing) {

    stopPlayback();

    return;

  }

  if (room.mode === "collect") {

    // 再生時には収集を終了する

    const result = await updateRoom(state => ({

      ...state,

      mode: "finished"

    }));

    if (!result?.committed) return;

  }

  if (!(await initAudio())) return;

  if (audioMuted) {

    toggleMute();

  }

  stopPlayback();

  playing = true;

  const version = ++playbackVersion;

  const tempo = Number($("tempo").value);

  const beat = 60 / tempo;

  // 再生中は音階・音の並びを固定

  const scale = selectedScale;

  const notes = room.notes.map(n => n.index);

  $("playMelody").textContent = "■ ていし";

  renderAll();

  notes.forEach((index, column) => {

    const timer = setTimeout(() => {

      if (version !== playbackVersion) return;

      highlightColumn(column);

      flashNote(index);

      playNote(

        SCALES[scale].midi[index],

        Math.min(1.15, beat * 1.12)

      );

    }, 100 + column * beat * 1000);

    playbackTimers.push(timer);

  });

  const endTimer = setTimeout(() => {

    if (version === playbackVersion) {

      stopPlayback();

    }

  }, 100 + notes.length * beat * 1000 + 500);

  playbackTimers.push(endTimer);

}


// =====================================
// 10. 全体表示の更新
// =====================================

function renderInstruction() {

  let message = "";

  if (TEACHER) {

    if (room.mode === "collect") {

      message =
        "つぎの ひとは おとを ひとつ えらんでね";

    } else if (room.mode === "finished") {

      message =
        "みんなの せんりつを きいてみよう";

    } else {

      message =
        "じゆうに おとを ならしてみよう";

    }

  } else {

    if (room.mode === "collect") {

      message = alreadySubmitted()

        ? "ありがとう！ みんなの おとを きこう"

        : "じぶんの ばんに おとを ひとつ えらぼう";

    } else if (room.mode === "finished") {

      message =
        "みんなの せんりつが できたよ！";

    } else {

      message =
        "すきな おとを ならしてみよう";

    }

  }

  $("instruction").textContent = message;

}


function renderAll() {

  document.querySelectorAll(".scale-button")
    .forEach(button => {

      const index = Number(button.dataset.scale);

      button.classList.toggle(
        "active",
        index === selectedScale
      );

      button.disabled =

        playing ||

        sending ||

        (!TEACHER && room.mode !== "free") ||

        (TEACHER && room.mode === "collect");

    });

  renderInstruction();

  renderKeyboard();

  updateNoteHighlight();

  renderGrid();

  if (TEACHER) {

    $("playMelody").disabled =
      room.notes.length === 0;

    $("undoNote").disabled =
      playing || room.notes.length === 0;

    $("startCollect").disabled = playing;

    $("finishCollect").disabled =
      playing || room.mode !== "collect";

    $("tempo").disabled = playing;

    $("participantCount").disabled =
      room.mode === "collect" || playing;

  }

}


// =====================================
// 11. Firebase通信の開始
// =====================================

async function startConnection() {

  try {

    await ready;

    networkReady = true;

    onValue(

      ref(db, ".info/connected"),

      snapshot => {

        connected = snapshot.val() === true;

        $("connectionStatus").textContent =

          connected
            ? "● つながっています"
            : "せつぞくしています…";

        renderAll();

      }

    );

    onValue(

      roomRef,

      snapshot => {

        const previousMode = room.mode;
        const previousRound = room.round;

        room = normalizeRoom(snapshot.val());

        if (TEACHER) {

          selectedScale = room.scale;

          if (
            room.mode === "collect" ||
            room.round !== previousRound
          ) {

            $("participantCount").value =
              room.target;

          }

        } else if (

          room.mode !== "free" ||

          previousMode !== room.mode

        ) {

          selectedScale = room.scale;

        }

        renderAll();

      },

      error => {

        console.error(error);

        $("connectionStatus").textContent =
          "せつぞく エラー";

      }

    );

  } catch (error) {

    console.error(error);

    $("connectionStatus").textContent =
      "つながりませんでした";

  }

}


// =====================================
// 12. 全画面
// =====================================

async function toggleFullscreen() {

  try {

    if (!document.fullscreenElement) {

      await $("app").requestFullscreen();

    } else {

      await document.exitFullscreen();

    }

  } catch (error) {

    console.error(error);

  }

}


// =====================================
// 13. イベントの登録
// =====================================

document.querySelectorAll(".scale-button")
  .forEach(button => {

    button.addEventListener("click", () => {

      changeScale(Number(button.dataset.scale));

    });

  });

$("audioStart").addEventListener(
  "click",
  initAudio
);

$("volume").addEventListener(
  "input",
  updateVolume
);

$("muteSound").addEventListener(
  "click",
  toggleMute
);

$("stopSound").addEventListener(
  "click",
  stopPlayback
);

$("tempo").addEventListener("input", () => {

  $("tempoValue").textContent =
    $("tempo").value + " BPM";

});


// 教員用の操作

if (TEACHER) {

  document.body.classList.add("teacher");

  $("teacherPanel").hidden = false;

  $("title").textContent = "みんなの せんりつ";

  $("freeMode").addEventListener(
    "click",
    setFreeMode
  );

  $("startCollect").addEventListener(
    "click",
    startCollection
  );

  $("finishCollect").addEventListener(
    "click",
    finishCollection
  );

  $("playMelody").addEventListener(
    "click",
    playMelody
  );

  $("undoNote").addEventListener(
    "click",
    undoLastNote
  );

  $("resetMelody").addEventListener(
    "click",
    resetMelody
  );

  $("fullscreen").addEventListener(
    "click",
    toggleFullscreen
  );

}


// =====================================
// 14. 初期化
// =====================================

renderAll();

startConnection();