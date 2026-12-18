from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[1]
source = root / 'public' / 'brand' / 'robim-simulation-logo.png'
target = root / 'desktop' / 'robim-simulation-logo.ico'
if not source.is_file():
    raise SystemExit(f'Missing logo asset: {source}')
image = Image.open(source).convert('RGBA')
side = max(image.size)
canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
canvas.paste(image, ((side - image.width) // 2, (side - image.height) // 2), image)
canvas.save(target, format='ICO', sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
print(f'Generated {target}')
