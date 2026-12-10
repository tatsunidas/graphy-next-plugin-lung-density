/**
 * 肺葉と気道の分割（TotalSegmentator）。計算機の上で走る Python と、返った結果を本体の格子へ戻す処理。
 * - total タスク（肺 5 葉と気管）と lung_vessels タスク（気道の内腔）を使う。版を固定する。
 *   2.18.0 では両タスクとも商用ライセンスが要るモデルの一覧に無い。
 * - 画像は本体が匿名化して作った npz だけが渡る。重みは計算機側が取得する（このプラグインは配らない）。
 * - TotalSegmentator は既定で利用統計を作者のサーバーへ送る。ここでは送らないようにして実行する。
 */
import { L } from "../core/labels";

export const TOTALSEG_VERSION = "2.18.0";
export const LOBE_NAMES: Record<string, number> = {
  lung_upper_lobe_right: L.RUL,
  lung_middle_lobe_right: L.RML,
  lung_lower_lobe_right: L.RLL,
  lung_upper_lobe_left: L.LUL,
  lung_lower_lobe_left: L.LLL,
};

const PY_ENV = String.raw`
import json, os, subprocess, sys
from importlib import metadata as _md
import importlib.util


def importable(mod):
    try:
        return importlib.util.find_spec(mod) is not None
    except ModuleNotFoundError:
        return False


def version_of(dist):
    try:
        return _md.version(dist)
    except _md.PackageNotFoundError:
        return None


# パッケージを自分で入れるのは Colab（使い捨てのランタイム）のときだけ。利用者の環境は書き換えない
COLAB = bool(os.environ.get('COLAB_RELEASE_TAG')) or importable('google.colab')
os.makedirs('outputs', exist_ok=True)
`;

/** 画像を送らない事前チェック。何も入れない・書き換えない。 */
const PY_PROBE = String.raw`
out = {'colab': COLAB, 'python': sys.executable, 'missing': [], 'problem': None, 'cuda': None}
if not COLAB:
    for dist, mod in (('TotalSegmentator', 'totalsegmentator'), ('torch', 'torch'), ('numpy', 'numpy'), ('nibabel', 'nibabel')):
        v = version_of(dist) if importable(mod) else None
        if v is None or (dist == 'TotalSegmentator' and v != GRAPHY['version']):
            out['missing'].append(dist + ('==' + GRAPHY['version'] if dist == 'TotalSegmentator' else ''))
    if not out['missing']:
        try:
            import torch
            out['cuda'] = bool(torch.cuda.is_available())
        except Exception as e:
            out['problem'] = 'torch を読み込めません（' + type(e).__name__ + ': ' + str(e)[:200] + '）'
json.dump(out, open('outputs/env.json', 'w', encoding='utf-8'), ensure_ascii=False)
print('__progress__', 1.0, 'done', flush=True)
`;

const PY_RUN = String.raw`
import time
VER = GRAPHY['version']
T0 = time.time()
STAGES = {}


def stage(name, p):
    STAGES[name] = round(time.time() - T0, 1)
    print('__progress__', p, name, flush=True)


stage('setup', 0.02)
if version_of('TotalSegmentator') != VER:
    if not COLAB:
        raise RuntimeError('missing-packages: TotalSegmentator==' + VER + '|' + sys.executable)
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'TotalSegmentator==' + VER])
import numpy as np
import nibabel as nib
stage('packages', 0.1)

# npz → NIfTI。volume は [z, y, x]、origin/direction は LPS
z = np.load('inputs/0.npz')
series_meta = json.loads(bytes(z['meta.json'])) if 'meta.json' in z.files else {}
if str(series_meta.get('modality') or '').upper() != 'CT':
    raise RuntimeError('not-applicable: CT のシリーズだけに使えます')
vol, sp, org, dr = z['volume'], z['spacing'], z['origin'], z['direction']
if not (np.all(np.isfinite(sp)) and np.all(np.isfinite(org)) and np.all(np.isfinite(dr))):
    raise RuntimeError('no-geometry: このシリーズには患者座標がありません')
nz, ny, nx = vol.shape
lps = np.eye(4)
lps[:3, 0] = dr[0] * sp[2]
lps[:3, 1] = dr[1] * sp[1]
lps[:3, 2] = dr[2] * sp[0]
lps[:3, 3] = org
ras = np.diag([-1.0, -1.0, 1.0, 1.0]) @ lps   # NIfTI は RAS
work = os.path.abspath('work')
os.makedirs(work, exist_ok=True)
img = nib.Nifti1Image(np.ascontiguousarray(vol.transpose(2, 1, 0)), ras)
img.set_qform(ras, 1)
img.set_sform(ras, 1)
img.header.set_xyzt_units('mm')
image_path = os.path.join(work, 'image.nii.gz')
nib.save(img, image_path)
stage('prepared', 0.15)

# 推論は新しい Python のプロセスで走らせる
RUNNER = '''
import json, sys
import torch
import totalsegmentator.python_api as api
from totalsegmentator.map_to_binary import class_map
api.send_usage_stats = lambda *a, **k: None   # 利用統計を外へ送らない
a = json.load(open(sys.argv[1], encoding='utf-8'))

def usable_gpu():
    if not torch.cuda.is_available():
        return False
    try:
        (torch.zeros(1, 1, 8, 8, 8, device='cuda') + 1).sum().item()
        torch.nn.functional.conv3d(torch.zeros(1, 1, 8, 8, 8, device='cuda'), torch.zeros(1, 1, 3, 3, 3, device='cuda'))
        return True
    except Exception as e:
        print('GPU を使えません: ' + str(e)[:200], flush=True)
        return False

def run(device):
    ts = api.totalsegmentator
    print('__progress__', 0.2, 'lobes-' + device, flush=True)
    ts(a['input'], a['lobes'], ml=True, task='total', roi_subset=a['rois'], device=device, quiet=True)
    if a['airways']:
        print('__progress__', 0.55, 'airways-' + device, flush=True)
        ts(a['input'], a['vessels'], ml=True, task='lung_vessels', device=device, quiet=True)

device = 'gpu' if usable_gpu() else 'cpu'
if device == 'gpu':
    try:
        run('gpu')
    except Exception as e:
        print('GPU で失敗したので CPU でやり直します: ' + str(e)[:300], flush=True)
        device = 'cpu'
        run('cpu')
else:
    run('cpu')
json.dump({'device': device,
           'gpu': torch.cuda.get_device_name(0) if device == 'gpu' else None,
           'total': {v: int(k) for k, v in class_map['total'].items()},
           'vessels': {v: int(k) for k, v in class_map['lung_vessels'].items()}}, open(sys.argv[2], 'w'))
'''
args = {'input': image_path, 'lobes': os.path.join(work, 'lobes.nii.gz'), 'vessels': os.path.join(work, 'vessels.nii.gz'),
        'rois': list(GRAPHY['lobes']) + ['trachea'], 'airways': bool(GRAPHY['airways'])}
args_path = os.path.join(work, 'run-args.json')
info_path = os.path.join(work, 'run-info.json')
json.dump(args, open(args_path, 'w', encoding='utf-8'))
stage('inference', 0.2)
err_path = os.path.join(work, 'run-error.log')
with open(err_path, 'w', encoding='utf-8') as err:
    # 途中の段階を画面へ届けるため、出力はためずに流す
    proc = subprocess.Popen([sys.executable, '-c', RUNNER, args_path, info_path], stdout=subprocess.PIPE, stderr=err, encoding='utf-8',
                            errors='replace', env={**os.environ, 'PYTHONIOENCODING': 'utf-8', 'PYTHONUNBUFFERED': '1'})
    try:
        for line in proc.stdout:
            print(line, end='', flush=True)
        proc.wait()
    except BaseException:
        proc.kill()
        raise
if proc.returncode != 0:
    with open(err_path, encoding='utf-8', errors='replace') as f:
        tail = f.read().strip().splitlines()[-30:]
    print('\n'.join(tail), file=sys.stderr, flush=True)
    last = next((l for l in reversed(tail) if l.strip()), 'unknown error')
    raise RuntimeError('totalseg-failed: ' + last[:500])
info = json.load(open(info_path))
stage('inferred', 0.85)


def to_input_grid(path):
    """出力の格子 → 入力の格子（同じなら写すだけ。違えば最近傍で取り直す）。戻りは [x, y, z]。"""
    o = nib.load(path)
    lab = np.rint(np.asanyarray(o.dataobj)).astype(np.int32)
    if lab.ndim != 3:
        raise RuntimeError('unexpected-output-shape: ' + str(lab.shape))
    m = np.linalg.inv(o.affine) @ ras
    if lab.shape == (nx, ny, nz) and np.allclose(m, np.eye(4), atol=1e-3):
        return lab
    res = np.zeros((nx, ny, nz), np.int32)
    ii, jj = np.meshgrid(np.arange(nx), np.arange(ny), indexing='ij')
    for k in range(nz):
        p = m @ np.stack([ii.ravel(), jj.ravel(), np.full(ii.size, k), np.ones(ii.size)])
        q = np.rint(p[:3]).astype(np.int64)
        inside = np.all((q >= 0) & (q < np.array(lab.shape)[:, None]), axis=0)
        v = np.zeros(ii.size, np.int32)
        v[inside] = lab[q[0, inside], q[1, inside], q[2, inside]]
        res[:, :, k] = v.reshape(nx, ny)
    return res


lobes = to_input_grid(args['lobes'])
out = np.zeros(lobes.shape, np.uint8)
for name, code in GRAPHY['lobes'].items():
    out[lobes == info['total'][name]] = code
trachea = lobes == info['total']['trachea']
if args['airways']:
    air = to_input_grid(args['vessels']) == info['vessels']['lung_airways']
    out[air] = GRAPHY['airwayCode']
out[trachea] = GRAPHY['tracheaCode']
zyx = np.ascontiguousarray(out.transpose(2, 1, 0))
np.save('outputs/labels.npy', zyx)
stage('done', 1.0)
json.dump({
    'version': version_of('TotalSegmentator'),
    'airways': args['airways'],
    'device': info['device'],
    'gpu': info['gpu'],
    'shape': [int(nz), int(ny), int(nx)],
    'geometry': {'spacing': sp.tolist(), 'origin': org.tolist(), 'direction': dr.tolist()},
    'stages': STAGES,
}, open('outputs/labels.json', 'w', encoding='utf-8'), ensure_ascii=False)
`;

const header = (cfg: unknown): string => `GRAPHY = __import__('json').loads(${JSON.stringify(JSON.stringify(cfg))})\n`;

export const buildProbeScript = (): string => header({ version: TOTALSEG_VERSION }) + PY_ENV + PY_PROBE;

export const buildRunScript = (opts: { airways: boolean }): string =>
  header({ version: TOTALSEG_VERSION, lobes: LOBE_NAMES, airways: opts.airways, airwayCode: L.AIRWAY, tracheaCode: L.TRACHEA }) +
  PY_ENV +
  PY_RUN;

/** 利用者に見せる導入コマンド。計算機が実際に使う Python を名指しする。 */
export function installCommand(python: string, packages: string[]): string {
  const exe = /^[\w./:\\-]+$/.test(python) ? python : `"${python}"`;
  return `${exe} -m pip install ${packages.join(" ")}`;
}

export function missingPackages(errorValue: string): { names: string[]; python: string } | null {
  const m = /^missing-packages: ([^|]+)\|(.+)$/s.exec(errorValue);
  return m ? { names: m[1]!.trim().split(/\s+/), python: m[2]!.trim() } : null;
}

/** numpy の .npy（v1/v2・C 順・uint8）を読む。 */
export function parseNpyU8(bytes: Uint8Array): { shape: number[]; data: Uint8Array } {
  const magic = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59];
  if (bytes.length < 10 || magic.some((b, i) => bytes[i] !== b)) throw new Error("npy-magic");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const v1 = bytes[6] === 1;
  const length = v1 ? dv.getUint16(8, true) : dv.getUint32(8, true);
  const start = v1 ? 10 : 12;
  const text = new TextDecoder("latin1").decode(bytes.subarray(start, start + length));
  const descr = /'descr':\s*'([^']+)'/.exec(text)?.[1];
  if (descr !== "|u1" && descr !== "<u1") throw new Error(`npy-dtype ${descr}`);
  if (/'fortran_order':\s*True/.test(text)) throw new Error("npy-fortran-order");
  const shape = (/'shape':\s*\(([^)]*)\)/.exec(text)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  const n = shape.reduce((a, b) => a * b, 1);
  if (bytes.length < start + length + n) throw new Error("npy-truncated");
  return { shape, data: bytes.slice(start + length, start + length + n) };
}

export interface NpzGeometry {
  spacing: number[];
  origin: number[];
  direction: number[][];
}

/**
 * 返ったラベル（npz の並び [z, y, x]）を、loadVolume の並びに写す。患者座標で 1 枚ずつ照らし合わせるので、
 * 並び順が違っても対応し、面内の格子や位置がずれていれば止まる。
 */
export function toVolumeOrder(
  labels: Uint8Array,
  shape: number[],
  geometry: NpzGeometry,
  vol: { dims: [number, number, number]; worldToIndex: number[] },
): Uint8Array {
  const [nz, ny, nx] = shape as [number, number, number];
  const [vx, vy, vz] = vol.dims;
  if (nx !== vx || ny !== vy || nz !== vz) throw new Error(`grid-mismatch: ${nx}x${ny}x${nz} vs ${vx}x${vy}x${vz}`);
  const [dz, dy, dx] = geometry.spacing as [number, number, number];
  const w = vol.worldToIndex;
  const toIndex = (i: number, j: number, k: number) => {
    const p = [0, 1, 2].map((a) => geometry.origin[a]! + i * dx * geometry.direction[0]![a]! + j * dy * geometry.direction[1]![a]! + k * dz * geometry.direction[2]![a]!);
    return [0, 1, 2].map((r) => w[r * 4]! * p[0]! + w[r * 4 + 1]! * p[1]! + w[r * 4 + 2]! * p[2]! + w[r * 4 + 3]!);
  };
  const out = new Uint8Array(labels.length);
  const seen = new Uint8Array(nz);
  const tolerance = 0.25;
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < tolerance);
  for (let k = 0; k < nz; k++) {
    const origin = toIndex(0, 0, k);
    const target = Math.round(origin[2]!);
    if (
      !near(origin, [0, 0, target]) ||
      !near(toIndex(nx - 1, 0, k), [nx - 1, 0, target]) ||
      !near(toIndex(0, ny - 1, k), [0, ny - 1, target]) ||
      target < 0 ||
      target >= nz ||
      seen[target]
    ) {
      throw new Error(`grid-mismatch at slice ${k}`);
    }
    seen[target] = 1;
    out.set(labels.subarray(k * nx * ny, (k + 1) * nx * ny), target * nx * ny);
  }
  return out;
}
