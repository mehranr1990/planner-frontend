import { describe, expect, it } from "vitest";
import { encodeVoiceWav } from "./voice-wav";
describe("Voice recording contract",()=>{
  it("rejects empty or oversized audio before upload",()=>{expect(()=>encodeVoiceWav([],16000)).toThrow();expect(()=>encodeVoiceWav([new Float32Array(6*1024*1024)],16000)).toThrow();});
  it("produces a mono PCM WAV Blob for actual samples",()=>{const blob=encodeVoiceWav([new Float32Array([-1,0,1])],16000);expect(blob.type).toBe("audio/wav");expect(blob.size).toBe(50);});
});
