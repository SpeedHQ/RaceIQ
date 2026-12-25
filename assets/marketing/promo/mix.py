import sys,os,re
import numpy as np,soundfile as sf,librosa,subprocess as sp
from scipy.signal import resample_poly,butter,sosfiltfilt
from scipy.ndimage import maximum_filter1d,uniform_filter1d
HERE=os.path.dirname(os.path.abspath(__file__)); OUTDIR=os.path.abspath(os.path.join(HERE,"../../../tmp/promo"))
RL=len(sys.argv)>1; R=.4807/.51 if RL else 1; END=round(107.52*R*30)/30
sr=48000; n=int(END*sr); t=np.arange(n)/sr
TAG="rl" if RL else "main"; W=OUTDIR+"/mix"; os.makedirs(W,exist_ok=True)
D=OUTDIR+"/redline" if RL else OUTDIR
OUT=os.environ.get("MIX_OUT") or f"{D}/assets/mix.mp3"
LUFS,LUFS_MIN,MAX_GR,TP_MP3=-14,-15,3,-1.0
VOICE,LINE_DUCK,CAUTION_DUCK,SING_CUT,MID_DIP=-13,10,7.5,10,4
ld=lambda f: librosa.load(f,sr=sr,mono=True)[0]
db=lambda g: 10**(g/20)
rms=lambda x: 20*np.log10(np.sqrt((x**2).mean())+1e-9)

def hold(a,b,up,down):
    """0..1 curve with cosine ramps: 1 between a and b, `up` s before a, `down` s after b."""
    return .5-.5*np.cos(np.pi*np.interp(t,[a-up,a,b,b+down],[0,1,1,0]))

def nrm(x,level): a=x[np.abs(x)>.02]; return x*db(level)/np.sqrt((a**2).mean())

def loudness(f):
    e=sp.run(["ffmpeg","-hide_banner","-nostats","-i",f,"-af","ebur128=peak=true:framelog=quiet","-f","null","-"],capture_output=True,text=True,check=True).stderr
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS",e)[-1]),float(re.findall(r"Peak:\s+(-?[\d.]+) dBFS",e)[-1])

def peaks(x):
    """True peak per sample across channels, from 4x oversampling."""
    return np.abs(resample_poly(x,4,1,axis=0)).max(1).reshape(-1,4).max(1)

def limit(x,ceiling,look=.005,release=.15):
    over=np.maximum(0,20*np.log10(peaks(x)+1e-9)-ceiling)
    w=int(look*sr)|1
    k=np.arange(len(x))/(release*sr)
    held=np.exp(np.maximum.accumulate(np.log(maximum_filter1d(over,w)+1e-9)+k)-k)
    gr=uniform_filter1d(held,w)
    return x*db(-gr)[:,None],gr

if RL:
    q=.4807; S0=56.270+10*q-6*q
    redline=f"{W}/redline.wav"; sp.run(["ffmpeg","-v","error","-y","-i",HERE+"/music/redline.m4a","-c:a","pcm_s16le",redline],check=True)
    lay=lambda f: librosa.load(f,sr=sr,mono=False)[0][:,int(S0*sr):int(S0*sr)+n]
    sing=hold(33.1*R+.9,43.86*R-.9,.9,.9)
    bed=(lay(redline)-lay(HERE+"/music/redline-vocals.flac")*(1-db(-SING_CUT*sing))).T
else: y,_=librosa.load(HERE+"/music/heart-on-red.mp3",sr=sr,mono=False); i=int(40.635*sr); bed=y[:,i:i+n].T.copy()
bed*=(np.interp(t,[0,.12],[0,1])*np.cos(np.interp(t,[END-3.2,END-.1],[0,np.pi/2]))**1.2)[:,None]
bed*=db(-17)/np.sqrt((bed**2).mean())

vo=np.zeros(n); span={}
V=(("driver",HERE+"/voices/driver.wav",34.327),("answer",HERE+"/voices/answer.wav",37.213),("caution",HERE+"/voices/caution.wav",66.73))
for k,f,at in V:
    at*=R; x=nrm(ld(f),VOICE); i=int(at*sr); vo[i:i+len(x)]+=x
    loud=np.flatnonzero(np.abs(x)>.02); span[k]=(at+loud[0]/sr,at+loud[-1]/sr); print(k,"speech",*np.round(span[k],2))
line,caution=hold(span["driver"][0],span["answer"][1],.7,1.0),hold(*span["caution"],.7,1.0)
duck=LINE_DUCK*line+CAUTION_DUCK*caution
mid=sosfiltfilt(butter(1,[1500,4000],"band",fs=sr,output="sos"),bed,axis=0)
dbed=(bed-mid*(1-db(-MID_DIP*(line+caution)))[:,None])*db(-duck)[:,None]; m=dbed+vo[:,None]

sf.write(f"{W}/{TAG}.raw.wav",m,sr,subtype="FLOAT"); raw,rawtp=loudness(f"{W}/{TAG}.raw.wav")
ceiling=-1.5
for _ in range(6):
    top=20*np.log10(peaks(m).max())
    gain=LUFS-raw
    for _ in range(3):
        gain=max(min(gain,ceiling+MAX_GR-top),LUFS_MIN-raw)
        out,gr=limit(m*db(gain),ceiling); sf.write(f"{W}/{TAG}.master.wav",out,sr,subtype="PCM_24")
        i_,_tp=loudness(f"{W}/{TAG}.master.wav")
        if abs(LUFS-i_)<=.1: break
        gain+=LUFS-i_
    sp.run(["ffmpeg","-v","error","-y","-i",f"{W}/{TAG}.master.wav","-ar","48000","-c:a","libmp3lame","-b:a","256k",OUT],check=True)
    I,TP=loudness(OUT)
    if TP<=TP_MP3: break
    ceiling-=TP-TP_MP3+.1
else: sys.exit(f"mp3 true peak {TP} dBTP still above {TP_MP3}")
np.savez(f"{W}/{TAG}.npz",duck=duck,gr=gr,gain=gain)
print(f"{OUT}: {I} LUFS, {TP} dBTP | raw {raw} LUFS {rawtp} dBTP, gain {gain:.2f} dB, ceiling {ceiling:.2f}, limiter max {gr.max():.2f} p99 {np.percentile(gr,99):.2f} median {np.median(gr):.2f} dB, over .5 dB {100*(gr>.5).mean():.1f}% of time")
for k,(a,b) in span.items():
    s=slice(int(a*sr),int(b*sr)); v,b_=rms(vo[s]),rms(dbed[s]); print(f"{k}: voice {v:.1f} bed {b_:.1f} gap {v-b_:.1f} dB, limiter max {gr[s].max():.2f}")
r=lambda x,a,b: round(float(rms(x[int(a*sr):int(b*sr)])),1)
print("music per 4 s",[r(dbed,a,a+4) for a in range(0,int(END)-4,4)])
on=librosa.onset.onset_strength(y=bed.mean(1),sr=sr,hop_length=240); f=lambda s:int(s*sr/240)
for c in (3.06,5.61,8.67,14.28,20.40,33.66,43.86,58.14,68.34,74.46,90.78,102.0): c*=R; w=on[f(c-.2):f(c+.2)]; print(round(c,2),"beat off ms",round((w.argmax()*240/sr-.2)*1000),end="; ")
print()
