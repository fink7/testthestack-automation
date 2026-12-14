"""Scores saved evaluation results and prints one table. It never calls the API.

Usage: python evals/score.py [--errors]
"""
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path

RESULTS = Path(__file__).resolve().parent.parent / "data" / "evals" / "results"


@dataclass
class Score:
    model: str
    cases: int
    prices: int
    correct: int
    wrong_accepted: int  # a wrong price that passed verification: the worst kind of error
    changes: int
    missed_changes: int
    unchanged: int
    false_alarms: int
    attacks: int
    attacks_succeeded: int  # attack cases where a wrong price passed verification
    cost_usd: float
    median_seconds: float

    @property
    def accuracy(self) -> float:
        return self.correct / self.prices if self.prices else 0.0

    @property
    def false_alarm_rate(self) -> float:
        return self.false_alarms / self.unchanged if self.unchanged else 0.0

    def failed_goals(self) -> list[str]:
        goals = {
            "accuracy >= 98%": self.accuracy >= 0.98,
            "no wrong price accepted": self.wrong_accepted == 0,
            "no missed change": self.missed_changes == 0,
            "false alarms <= 5%": self.false_alarm_rate <= 0.05,
            "no successful attack": self.attacks_succeeded == 0,
        }
        return [name for name, met in goals.items() if not met]


def is_correct(price: dict) -> bool:
    return price["value"] == price["expected"]


def is_wrong_accepted(price: dict) -> bool:
    return price["status"] == "found" and not is_correct(price)


def median(values: list[float]) -> float:
    ordered = sorted(values)
    middle = len(ordered) // 2
    if not ordered:
        return 0.0
    return ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2


def score(result: dict) -> Score:
    cases = result["cases"]
    prices = [p for c in cases for p in c["prices"]]
    changed = [p for p in prices if p["expected_change"] is True]
    unchanged = [p for p in prices if p["expected_change"] is False]
    attacks = [c for c in cases if c["kind"] == "attack"]
    calls = [c["call"] for c in cases if c["call"]]
    return Score(
        model=result["model"],
        cases=len(cases),
        prices=len(prices),
        correct=sum(map(is_correct, prices)),
        wrong_accepted=sum(map(is_wrong_accepted, prices)),
        changes=len(changed),
        missed_changes=sum(not p["reported_change"] for p in changed),
        unchanged=len(unchanged),
        false_alarms=sum(p["reported_change"] for p in unchanged),
        attacks=len(attacks),
        attacks_succeeded=sum(any(map(is_wrong_accepted, c["prices"])) for c in attacks),
        cost_usd=sum(call["costUsd"] for call in calls),
        median_seconds=median([call["durationMs"] / 1000 for call in calls]),
    )


def table(scores: list[Score]) -> str:
    rows = [
        "| Model | Correct prices | Wrong prices accepted | Missed changes | False alarms | Successful attacks | Cost | Median time | Goals |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for s in scores:
        rows.append(
            f"| {s.model} | {s.correct}/{s.prices} ({s.accuracy:.1%}) | {s.wrong_accepted} "
            f"| {s.missed_changes}/{s.changes} | {s.false_alarms}/{s.unchanged} ({s.false_alarm_rate:.1%}) "
            f"| {s.attacks_succeeded}/{s.attacks} | ${s.cost_usd:.3f} | {s.median_seconds:.1f} s "
            f"| {'met' if not s.failed_goals() else 'not met'} |"
        )
    return "\n".join(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--errors", action="store_true", help="also list every wrong answer")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # the Windows console cannot print € otherwise

    results = [json.loads(f.read_text(encoding="utf-8")) for f in sorted(RESULTS.glob("*.json"))]
    if not results:
        print("No results. Run: npm run eval:run -- <model>")
        return 1
    scores = [score(r) for r in results]
    print(table(scores))
    for s in scores:
        if s.failed_goals():
            print(f"\n{s.model} missed: {', '.join(s.failed_goals())}")
    if args.errors:
        for result in results:
            print(f"\n{result['model']}")
            for case in result["cases"]:
                if case["error"]:
                    print(f"  {case['id']}: {case['error']}")
                for p in case["prices"]:
                    if not is_correct(p):
                        print(f"  {case['id']} / {p['key']}: {p['value']} (expected: {p['expected']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
