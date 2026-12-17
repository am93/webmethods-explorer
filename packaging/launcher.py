"""PyInstaller entry point for WebMethodsExplorer."""
import multiprocessing
import sys

from app.portable.startup import main

if __name__ == "__main__":
    multiprocessing.freeze_support()
    sys.exit(main())
