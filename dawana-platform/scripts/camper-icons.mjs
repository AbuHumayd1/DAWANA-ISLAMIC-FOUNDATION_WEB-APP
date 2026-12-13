import { readFileSync, writeFileSync } from 'node:fs'
import { inflateSync, deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const publicPath = name => fileURLToPath(new URL('../public/'+name, import.meta.url))
const input = readFileSync(publicPath('dawana-official-logo.png'))
const width=input.readUInt32BE(16),height=input.readUInt32BE(20)
if(input[24]!==8||input[25]!==3||input[28]!==0)throw Error('Expected unchanged indexed official logo PNG')
let palette,alpha;const chunks=[]
for(let pos=8;pos<input.length;){const len=input.readUInt32BE(pos),type=input.toString('ascii',pos+4,pos+8),bytes=input.subarray(pos+8,pos+8+len);if(type==='PLTE')palette=bytes;if(type==='tRNS')alpha=bytes;if(type==='IDAT')chunks.push(bytes);pos+=12+len}
const raw=inflateSync(Buffer.concat(chunks)), pixels=Buffer.alloc(width*height)
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c}
for(let y=0;y<height;y++){const f=raw[y*(width+1)];if(f>4)throw Error('Invalid logo filter');for(let x=0;x<width;x++){const i=y*width+x,a=x?pixels[i-1]:0,b=y?pixels[i-width]:0,c=x&&y?pixels[i-width-1]:0;pixels[i]=(raw[y*(width+1)+x+1]+[0,a,b,Math.floor((a+b)/2),paeth(a,b,c)][f])&255}}
function crc(data){let n=0xffffffff;for(const byte of data){n^=byte;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0)}return(n^0xffffffff)>>>0}
function chunk(type,data){const body=Buffer.concat([Buffer.from(type),data]),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);body.copy(out,4);out.writeUInt32BE(crc(body),8+data.length);return out}
function icon(size,maskable=false){const canvas=Buffer.alloc((size*3+1)*size),bg=[250,247,239],gold=[183,155,88],span=size*(maskable?.58:.72),scale=span/Math.max(width,height),w=width*scale,h=height*scale,left=(size-w)/2,top=(size-h)/2;for(let y=0;y<size;y++)for(let x=0;x<size;x++){let rgb=bg;const u=(x-left)/scale,v=(y-top)/scale;if(u>=0&&v>=0&&u<width&&v<height){const index=pixels[Math.floor(v)*width+Math.floor(u)],a=(alpha?.[index]??255)/255;rgb=bg.map((c,i)=>Math.round(c*(1-a)+palette[index*3+i]*a))}else if(!maskable){const dx=Math.max(Math.abs(x-size/2)-size*.32,0),dy=Math.max(Math.abs(y-size/2)-size*.32,0),dist=Math.hypot(dx,dy);if(Math.abs(dist-size*.11)<size*.003)rgb=gold}const pos=y*(size*3+1)+1+x*3;canvas.set(rgb,pos)}const header=Buffer.alloc(13);header.writeUInt32BE(size);header.writeUInt32BE(size,4);header[8]=8;header[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(canvas)),chunk('IEND',Buffer.alloc(0))])}
for(const [name,size,maskable] of [['dic-camper-180.png',180,false],['dic-camper-192.png',192,false],['dic-camper-512.png',512,false],['dic-camper-maskable-512.png',512,true]])writeFileSync(publicPath(name),icon(size,maskable))
