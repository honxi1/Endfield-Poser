"""Assemble the x64 Manager plugin with its offline JavaScript runtime."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

root = Path(__file__).resolve().parents[1]
name = 'EndfieldPoser-v0.4.27-applepie.dev17-win-x64.zip'

def digest(data):
    return hashlib.sha256(data).hexdigest()

def build(dependencies, out):
    lock = json.loads((root / 'tools/runtime-lock.json').read_text(encoding='utf8'))
    files = {}
    for filename in ('LICENSE', 'THIRD_PARTY_NOTICES', 'README.md',
                     'integrations/sbm/NOTICE.md', 'integrations/sbm/LICENSE.GPL-3.0',
                     'resources/character-thumbs/README.md'):
        files[filename] = (root / filename).read_bytes()
    for path in (root / 'licenses').glob('*.txt'):
        files['licenses/' + path.name] = path.read_bytes()
    for path in (root / 'solver').rglob('*'):
        if path.is_symlink():
            raise ValueError(path)
        if not path.is_file():
            continue
        key = path.relative_to(root / 'solver').as_posix()
        if path.name not in ('LICENSE','package.json','NOTICE.md','MOTION_NOTICES.md') and not (
            path.suffix == '.mjs' or key.startswith('engine/licenses/') and path.suffix == '.txt'
        ):
            raise ValueError(path)
        files['plugin/poser-local/' + key] = path.read_bytes()
    for filename, expected in lock.items():
        raw = (dependencies / filename).read_bytes()
        if digest(raw) != expected:
            raise ValueError('Unexpected dependency: ' + filename)
        files['plugin/poser-local/' + filename] = raw
    plugin = (root / 'build/poser-aph/plugin/poser.dll').read_bytes()
    for prefix in (str(root), root.as_posix(), 'C:\\Users\\', 'C:/Users/'):
        for encoding in ('utf-8', 'utf-16-le'):
            if prefix.encode(encoding).lower() in plugin.lower():
                raise ValueError('Rebuild the release DLL without local build paths')
    files['plugin/poser.dll'] = plugin
    files['SHA256SUMS'] = ''.join(digest(data) + '  ' + key + '\n'
                                  for key, data in sorted(files.items())).encode('utf8')
    out.mkdir(parents=True, exist_ok=True)
    path = out / name
    with ZipFile(path, 'x') as z:
        for key, raw in sorted(files.items()):
            z.writestr(ZipInfo(key, (2026,12,30,0,0,0)), raw, compress_type=ZIP_DEFLATED)
    with ZipFile(path) as z:
        if z.testzip() or set(z.namelist()) != set(files) or any(z.read(k) != v for k,v in files.items()):
            raise ValueError('ZIP verification failed')
    checksum = digest(path.read_bytes()) + '  ' + name + '\n'
    (out / (name + '.sha256')).write_bytes(checksum.encode('ascii'))
    print(checksum, end='')

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dependencies', type=Path, required=True, help='Root containing runtime/ and node_modules/three/')
    parser.add_argument('--out', type=Path, default=root / 'build/release')
    args = parser.parse_args()
    build(args.dependencies, args.out)
