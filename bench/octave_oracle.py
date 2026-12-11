"""Upper bound for automatic tempo-octave fixes (M2): per track, the best beat F of the beats as tracked,
doubled (midpoints added) or halved (either phase). Run: bench/.venv/bin/python bench/octave_oracle.py
"""
import json, sys
import numpy as np, mir_eval
sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent))
from score import reference
def doubled(b):
    b = np.array(b); return np.sort(np.concatenate([b, (b[1:] + b[:-1]) / 2])) if len(b) > 1 else b
def halved(b, phase): return np.array(b)[phase::2]
def F(ref, est): return mir_eval.beat.f_measure(mir_eval.beat.trim_beats(ref), mir_eval.beat.trim_beats(np.array(est, float)))
for method in ['multifeature', 'degara']:
    allf, best, kinds = [], [], {'as is': 0, 'x2': 0, 'x1/2': 0}
    for ds in ['ballroom', 'gtzan']:
        for r in json.load(open(f'bench/results/m2/{method}/{ds}.json'))['results']:
            ref = reference(r['dataset'], r['id'])[0]
            est = r['map']['follow']
            options = {'as is': F(ref, est), 'x2': F(ref, doubled(est)), 'x1/2': max(F(ref, halved(est, 0)), F(ref, halved(est, 1)))}
            k = max(options, key=options.get)
            allf.append(options['as is']); best.append(options[k])
            if options[k] > options['as is'] + 0.1: kinds[k] += 1
    print(method, 'F as tracked', round(np.mean(allf), 3), '| oracle best of x1, x2, x1/2', round(np.mean(best), 3), '| tracks fixed by', kinds)
