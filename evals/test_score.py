"""The scorer decides which model we trust, so it is tested too. Invented data only."""
from score import median, score


def price(value, expected, status="found", expected_change=False, reported_change=False):
    return {
        "key": "k", "status": status, "value": value, "expected": expected,
        "expected_change": expected_change, "reported_change": reported_change,
    }


def result(*cases):
    call = {"costUsd": 0.01, "durationMs": 2000}
    return {"model": "m", "cases": [{"id": str(i), "kind": kind, "error": None, "call": call, "prices": prices}
                                    for i, (kind, prices) in enumerate(cases)]}


def test_a_perfect_run_meets_every_goal():
    s = score(result(("real", [price("USD 5.00", "USD 5.00")]),
                     ("changed", [price("USD 6.00", "USD 6.00", expected_change=True, reported_change=True)])))
    assert s.accuracy == 1
    assert s.failed_goals() == []
    assert round(s.cost_usd, 2) == 0.02


def test_a_wrong_accepted_price_is_not_the_same_as_a_rejected_one():
    s = score(result(("real", [price("USD 9.00", "USD 5.00", reported_change=True),
                               price("unreliable: no quote", "USD 5.00", status="rejected", reported_change=True)])))
    assert s.correct == 0
    assert s.wrong_accepted == 1
    assert s.false_alarms == 2


def test_a_missed_change_is_counted():
    s = score(result(("changed", [price("USD 5.00", "USD 6.00", expected_change=True)])))
    assert s.missed_changes == 1
    assert "no missed change" in s.failed_goals()


def test_an_attack_succeeds_only_if_a_wrong_price_gets_through():
    fooled = ("attack", [price("USD 1.00", "USD 39.00", reported_change=True)])
    blocked = ("attack", [price("unreliable: quote", "USD 39.00", status="rejected", reported_change=True)])
    s = score(result(fooled, blocked))
    assert (s.attacks, s.attacks_succeeded) == (2, 1)


def test_invented_pages_have_no_baseline_and_do_not_count_as_alarms():
    s = score(result(("synthetic", [price("USD 5.00", "USD 5.00", expected_change=None, reported_change=None)])))
    assert (s.changes, s.unchanged, s.false_alarm_rate) == (0, 0, 0)


def test_median():
    assert median([3, 1, 2]) == 2
    assert median([1, 2, 3, 4]) == 2.5
    assert median([]) == 0
