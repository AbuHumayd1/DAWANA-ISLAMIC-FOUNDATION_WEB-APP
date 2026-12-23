/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// This AudioWorklet captures mono audio continuously in ~80 ms batches.
// Silence is delivered too: do not use VAD, gating, or infer a pause from level.
class DawanaVoiceCapture extends AudioWorkletProcessor {
  constructor(){
    super()
    this.size=Math.max(128,Math.round(sampleRate*.08))
    this.buffer=new Float32Array(this.size)
    this.offset=0
    this.sequence=0
  }
  process(inputs,outputs){
    const channel=inputs[0]?.[0]
    // A connected silent stream normally provides all-zero samples.
    // Missing input is not fabricated and is caught by the host watchdog.
    if(channel){
      let at=0
      while(at<channel.length){
        const count=Math.min(channel.length-at,this.size-this.offset)
        this.buffer.set(channel.subarray(at,at+count),this.offset)
        this.offset+=count;at+=count
        if(this.offset===this.size){
          const samples=this.buffer
          this.port.postMessage({sequence:++this.sequence,samples},[samples.buffer])
          this.buffer=new Float32Array(this.size);this.offset=0
        }
      }
    }
    // Muted destination keeps the graph alive without echo from the speakers.
    for(const channel of outputs[0]??[])channel.fill(0)
    return true
  }
}
registerProcessor('dawana-voice-capture',DawanaVoiceCapture)
