"""Build the weight-free YuE Remote iOS graphs on a coremltools build host."""
import argparse
from pathlib import Path

from yue2.ane.mil import MIL_VERSION, build_program


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rows", type=int, required=True, choices=range(512, 4097, 512))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    # P and S are independently rounded up from an acoustic context <= 24576.
    for prefix in range(1024, 24576 + 1, 1024):
        if prefix + args.rows > 24576 + 1534 or prefix < args.rows - 512:
            continue
        name = f"layers2_{args.rows}_{prefix}_plain_q512_k1024_{MIL_VERSION}"
        package = args.output / f"{name}.mlpackage"
        build_program([None, None], None, S=args.rows, P=prefix, qblk=512, kchunk=1024,
                      weights_as_inputs=True, target="iOS18", package_path=package)


if __name__ == "__main__":
    main()
