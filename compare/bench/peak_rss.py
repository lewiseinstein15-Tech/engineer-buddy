#!/usr/bin/env python3
"""peak_rss.py — startup timing and peak RSS for one command.

    python3 compare/bench/peak_rss.py [--runs 7] -- COMMAND [ARGS...]
    python3 compare/bench/peak_rss.py --rss -- COMMAND [ARGS...]

Prints one JSON object:

    {"runs": 7, "startup_ms_median": 1.9, "startup_ms_min": 1.8,
     "startup_ms_max": 2.4, "exit_codes": [0, 0, 0, 0, 0]}

    {"peak_rss_kb": 2712, "elapsed_ms": 92.5, "exit_code": 0}

Timing is `perf_counter` around `subprocess.run`. Peak RSS is the kernel's
`VmHWM` high-water mark, sampled every 0.5 ms; a single read after the peak
already reports the peak, so a short-lived process is still measured. This is
the command's own RSS: `ru_maxrss` of the child would include the fork's
copy-on-write inheritance from this interpreter and overstate a small binary
by an order of magnitude.
"""

import json
import statistics
import subprocess
import sys
import time


def read_vmhwm(pid):
    try:
        with open(f"/proc/{pid}/status") as handle:
            for line in handle:
                if line.startswith("VmHWM:"):
                    return int(line.split()[1])
    except (FileNotFoundError, ProcessLookupError):
        pass
    return 0


def measure_rss(args):
    started = time.perf_counter()
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    peak = 0
    while proc.poll() is None:
        peak = max(peak, read_vmhwm(proc.pid))
        time.sleep(0.0005)
    peak = max(peak, read_vmhwm(proc.pid))
    return {
        "peak_rss_kb": peak,
        "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 3),
        "exit_code": proc.returncode,
    }


def measure_startup(args, runs):
    times = []
    codes = []
    for _ in range(runs):
        started = time.perf_counter()
        proc = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        times.append((time.perf_counter() - started) * 1000.0)
        codes.append(proc.returncode)
    return {
        "runs": runs,
        "startup_ms_median": round(statistics.median(times), 3),
        "startup_ms_min": round(min(times), 3),
        "startup_ms_max": round(max(times), 3),
        "exit_codes": codes,
    }


def main(argv):
    mode = "startup"
    runs = 7
    args = argv[1:]
    while args:
        if args[0] == "--rss":
            mode = "rss"
            args = args[1:]
        elif args[0] == "--runs":
            runs = int(args[1])
            args = args[2:]
        elif args[0] == "--":
            args = args[1:]
            break
        else:
            break
    if not args:
        print(__doc__.strip(), file=sys.stderr)
        return 2

    report = measure_rss(args) if mode == "rss" else measure_startup(args, runs)
    json.dump(report, sys.stdout)
    sys.stdout.write("\n")
    if mode == "rss":
        return 0 if report["exit_code"] == 0 else 1
    return 0 if all(code == 0 for code in report["exit_codes"]) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
