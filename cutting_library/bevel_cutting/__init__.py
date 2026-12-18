"""Public drawing API, usable from the source checkout or the installed wheel."""
from .drawing_import import read_drawing, read_drawing_bytes

__version__ = '1.0.2'
__all__ = ['read_drawing', 'read_drawing_bytes']
