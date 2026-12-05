/** Mono PCM16 WAV: the published voice-file contract accepts audio/wav only. */
export function encodeVoiceWav(chunks: readonly Float32Array[], sampleRate: number): Blob {
  const length = chunks.reduce((n, c) => n + c.length, 0);
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || length === 0 || length * 2 + 44 > 10 * 1024 * 1024) throw new Error("Invalid WAV recording size");
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let i=0;i<value.length;i++) view.setUint8(offset+i,value.charCodeAt(i)); };
  text(0,"RIFF"); view.setUint32(4,36+length*2,true); text(8,"WAVE"); text(12,"fmt "); view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true); view.setUint32(24,sampleRate,true); view.setUint32(28,sampleRate*2,true); view.setUint16(32,2,true); view.setUint16(34,16,true); text(36,"data"); view.setUint32(40,length*2,true);
  let offset=44;
  for(const chunk of chunks) for(const sample of chunk){const value=Math.max(-1,Math.min(1,Number.isFinite(sample)?sample:0));view.setInt16(offset,Math.round(value*(value<0?32768:32767)),true);offset+=2;}
  return new Blob([buffer],{type:"audio/wav"});
}
