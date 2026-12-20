// Harness: Settings > Voice with a fake engine state (no microphone, no downloads). Query: state=fresh|downloading|ready.
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import VoiceSection from "@/components/settings/voice-section";
import { voiceEngine } from "@/lib/voice/engine";

const q = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", q.get("theme") !== "light");
const e = voiceEngine();
const state = q.get("state") ?? "ready";
e.models = [
  { id: "vad", label: "Speech detection (Silero VAD)", bytes: 15_000_000, state: state === "fresh" ? "missing" : "ready" },
  { id: "wake-pt", label: "Wake phrase, Portuguese (Vosk)", bytes: 32_000_000, state: state === "fresh" ? "missing" : "ready" },
  { id: "whisper-base", label: "Speech to text (Whisper base)", bytes: 150_000_000, state: state === "downloading" ? "downloading" : state === "fresh" ? "missing" : "ready", progress: 0.42 },
];
e.voices = [
  { uri: "ms-francisca", name: "Microsoft Francisca Online (Natural) - Portuguese (Brazil)", lang: "pt-BR", local: false },
  { uri: "ms-maria", name: "Microsoft Maria - Portuguese (Brazil)", lang: "pt-BR", local: true },
  { uri: "ms-aria", name: "Microsoft Aria Online (Natural) - English (United States)", lang: "en-US", local: false },
];
e.speak = () => {}; // never talk in a harness

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <div style={{ maxWidth: 760, margin: "24px auto", padding: "0 16px" }}><VoiceSection /></div>,
);
