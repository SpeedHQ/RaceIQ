"""Standalone Windows launcher: no RaceIQ server or desktop app required."""
import os
from pathlib import Path
import subprocess
import sys
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

HERE = Path(__file__).resolve().parent
LIBRARY = Path.home()/'Videos/RaceIQ Splats'
CUDA = Path(os.environ['LOCALAPPDATA'])/'RaceIQ/splat-tools/cuda310/Scripts/python.exe'


def launch(args):
    try:
        subprocess.Popen([sys.executable, str(HERE/'splat-studio.py'), '--console', *map(str,args)],
                         cwd=HERE.parent.parent, creationflags=subprocess.CREATE_NEW_CONSOLE)
    except OSError as exc:
        messagebox.showerror('Cannot start tool', str(exc))


def studio():
    win=tk.Tk(); win.title('RaceIQ Splat Studio'); box=ttk.Frame(win,padding=18); box.pack(fill='both',expand=True)
    ttk.Label(box,text='AC EVO · Splat Studio',font=('Segoe UI',16)).pack(anchor='w')
    ttk.Label(box,text='Standalone capture and reconstruction. RaceIQ does not need to run.').pack(anchor='w',pady=(0,12))
    def record(): launch(['bun',HERE/'splat-capture.ts'])
    def record_and_train(): launch(['bun',HERE/'splat-capture.ts','--train'])
    def select(): return filedialog.askdirectory(title='Select capture folder',initialdir=LIBRARY)
    def inspect(directory=None, *, action=None):
        directory=directory or select()
        if not directory: return
        p=Path(directory); args=[CUDA,HERE/'splat-inspector/serve.py',p,'--open','--port','0']
        if action: args.append(action)
        if not any((p/name).is_file() for name in ('recording-1080p30.mp4','video.mkv','video.mp4')):
            v=filedialog.askopenfilename(title='Select original ShadowPlay recording',initialdir=Path.home()/'Videos/NVIDIA',filetypes=[('Video','*.mp4 *.mkv')])
            if not v: return
            args+=['--video',v]
        launch(args)
    def compare():
        directory=select()
        if directory: launch([CUDA,HERE/'splat-process.py',directory,'--compare'])
    for title,action in [('Record game window + telemetry',record),('Record game window + telemetry, then train',record_and_train),('Browse for another recording or splat',inspect),('Compare telemetry against video-only training',compare)]:
        ttk.Button(box,text=title,command=action).pack(fill='x',pady=3)
    ttk.Label(box,text='Recordings with frame coordinates').pack(anchor='w',pady=(12,3))
    selected = tk.StringVar()
    def refresh():
        choices = []
        for root in sorted(LIBRARY.glob('AC EVO *'), reverse=True):
            for p in (root/'forward-only', root/'recovered', root):
                if (p/'frames.csv').is_file() and (p/'video.mkv').is_file():
                    choices.append(str(p.relative_to(LIBRARY)))
        picker.configure(values=choices)
        if selected.get() not in choices:
            selected.set(choices[0] if choices else '')
        for button in capture_buttons:
            button.configure(state='normal' if choices else 'disabled')
    picker = ttk.Combobox(box,textvariable=selected,state='readonly',postcommand=refresh,width=48)
    picker.pack(fill='x')
    capture_buttons = []
    for label, action in [('Inspect selected recording', None), ('Train selected recording', '--train'),
                          ('Resume training', '--resume'), ('Stop training', '--stop')]:
        button = ttk.Button(box, text=label, command=lambda flag=action: inspect(LIBRARY/selected.get(), action=flag))
        button.pack(fill='x', pady=3)
        capture_buttons.append(button)
    refresh()
    recordings = sorted({p.parents[2] for p in LIBRARY.glob('*/all-laps-*/result/metrics.json')
                         if (p.parent/'scenery.ply').is_file()}, key=lambda p: p.name)
    if recordings:
        ttk.Label(box,text='Completed all-laps reconstructions').pack(anchor='w',pady=(12,3))
        for recording in recordings:
            ttk.Button(box,text=f'Open {recording.name}',command=lambda p=recording: inspect(p)).pack(fill='x',pady=3)
    win.mainloop()


if __name__=='__main__':
    if sys.argv[1:2]==['--console']:
        try: subprocess.run(sys.argv[2:],check=True)
        except (OSError,subprocess.CalledProcessError) as e: print(e, file=sys.stderr)
        input('Press Enter to close. ')
    else: studio()
