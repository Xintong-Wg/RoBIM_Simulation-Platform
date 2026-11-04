import sys

import cadquery as cq


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: convert_step.py input.step output.stl")
    shape = cq.importers.importStep(sys.argv[1])
    cq.exporters.export(shape, sys.argv[2], exportType="STL", tolerance=0.8, angularTolerance=0.2)


if __name__ == "__main__":
    main()
