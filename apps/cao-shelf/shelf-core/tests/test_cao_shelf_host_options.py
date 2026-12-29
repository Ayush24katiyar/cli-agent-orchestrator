"""HostOptions: what a host that leaves every option off (Kiro Crew) gets, and the options the
Hermes host turns on that the other suites do not cover.

The defaults are the behaviour shelf-core had before the options existed: a Start waits 30 s and
a timeout is the plain retryable ``cao_timeout``, ``/profiles`` has no ``start_timeout_seconds``,
a refused Start has one fixed message and ``detail.cao_status`` only, a prompt is read with
``mode=full`` and only the ``mock_cli`` approval gets quick answers, a connect timeout is a
``cao_timeout``, and the first revision is 1.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cao_shelf_support as sup
import pytest
from cao_shelf.actions import (
    HERMES_OPTIONS,
    START_READ_TIMEOUT,
    HostOptions,
    start_timeout_seconds,
)
from cao_shelf.cao import CaoClient
from cao_shelf.config import DEFAULTS
from cao_shelf.errors import ShelfError
from cao_shelf.ledger import Ledger
from cao_shelf.poller import Poller, restart_revision_base
from cao_shelf_support import ActionsRig, validate

WAITING = "b94da5c6"  # the tester in payments-fix, waiting_user_answer on the busy day
GENERIC = (
    "CAO refused to start the session. Check that the name is not already used, the working "
    "directory exists and the profile is installed."
)
KIRO_TIMEOUT = (
    "Kiro CLI initialization timed out waiting for the agent prompt "
    "(engine=v2, profile='developer')"
)
MENU = (sup.FIXTURES / "screens" / "claude_code_menu.txt").read_text()


def _rig(tmp_path: Path, options: HostOptions = HostOptions(), **health: Any) -> ActionsRig:
    r = ActionsRig(tmp_path, "busy", options=options)
    r.cao.health_extra = dict(health)
    return r.warm()


def _body(key: int = 7, profile: str = "developer") -> Dict[str, Any]:
    return {
        "idempotency_key": f"{key:032x}",
        "agent_profile": profile,
        "working_directory": "/work/project",
    }


def _spy(rig: ActionsRig) -> List[Tuple[str, str, Optional[float]]]:
    seen: List[Tuple[str, str, Optional[float]]] = []
    real = rig.opener.open

    def spy(req: Any, timeout: Optional[float] = None) -> Any:
        seen.append((req.get_method(), req.full_url, timeout))
        return real(req, timeout=timeout)

    rig.opener.open = spy  # type: ignore[method-assign]
    return seen


def _refuse(rig: ActionsRig, status: int, detail: str) -> None:
    real = rig.cao._route

    def route(method: str, path: str, query: Dict[str, str], body: Any) -> Any:
        if method == "POST" and path == "/sessions":
            return status, {"detail": detail}
        return real(method, path, query, body)

    rig.cao._route = route  # type: ignore[method-assign]


def _start_error(rig: ActionsRig) -> ShelfError:
    with pytest.raises(ShelfError) as exc:
        rig.actions.start(_body())
    return exc.value


def test_the_defaults_are_off_and_hermes_turns_each_on() -> None:
    assert HostOptions() == HostOptions(False, False, False)
    assert HERMES_OPTIONS == HostOptions(True, True, True)


# ----------------------------------------------------------------------------- Kiro Crew: Start
def test_default_start_waits_30_s_and_reads_no_profile(tmp_path: Path) -> None:
    rig = _rig(tmp_path, provider_init_timeout=600)
    rig.cao.profile_details["developer"] = {"provider_init_timeout": 900}
    seen = _spy(rig)
    rig.actions.start(_body())
    assert [t for m, url, t in seen if m == "POST"] == [START_READ_TIMEOUT] == [30.0]
    assert not [url for m, url, _ in seen if "/agents/profiles" in url]


def test_default_start_timeout_is_the_plain_retryable_cao_timeout(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    rig.cao.mode = "slow"
    e = _start_error(rig)
    assert (e.code, e.http_status, e.retryable) == ("cao_timeout", 504, True)
    assert e.message == "CAO did not answer in time"
    assert e.detail is None
    validate("errors.schema.json", e.envelope())


def test_default_profiles_reply_has_no_start_wait(tmp_path: Path) -> None:
    rig = _rig(tmp_path, provider_init_timeout=120)
    first = rig.actions.profiles()
    assert set(first) == {"profiles"}
    assert set(rig.actions.profiles()) == {"profiles"}  # the cached reply too
    validate("actions.schema.json", first, "Profiles")


@pytest.mark.parametrize(
    "status, detail",
    [
        (409, "Session 'cao-x' already exists"),
        (400, "Working directory does not exist: '/nope'"),
        (500, "Failed to create session: " + KIRO_TIMEOUT),
        (500, "Failed to create session: MiniMax Code initialization timed out after 120s"),
        (400, "something CAO has never said"),
    ],
)
def test_default_start_error_is_one_fixed_message_and_the_status(
    tmp_path: Path, status: int, detail: str
) -> None:
    rig = _rig(tmp_path, provider_init_timeout=60)
    _refuse(rig, status, detail)
    e = _start_error(rig)
    assert (e.code, e.message, e.detail) == ("cao_error", GENERIC, {"cao_status": status})
    validate("errors.schema.json", e.envelope())


# ---------------------------------------------------------------------------- Kiro Crew: prompt
def test_default_prompt_reads_full_output_only(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    rig.cao.outputs[WAITING] = "line one\n\x1b[1mAPPROVAL_REQUIRED: push to origin?\x1b[0m\n"
    got = rig.actions.prompt(WAITING)
    assert got["tail"] == ["line one", "APPROVAL_REQUIRED: push to origin?"]
    assert got["suggested"] == [{"label": "Approve", "send": "y"}, {"label": "Deny", "send": "n"}]
    assert rig.cao.reads_in_mode(WAITING, "screen") == 0
    assert rig.cao.reads_in_mode(WAITING, "full") == 1
    # the answer's re-read is the same full read, so the token matches
    out = rig.actions.answer(
        WAITING,
        {
            "answer": "y",
            "expect_status": "waiting_user_answer",
            "prompt_token": got["prompt_token"],
        },
    )
    assert out["delivered"] is True
    assert rig.cao.reads_in_mode(WAITING, "screen") == 0


def test_default_claude_code_menu_gets_no_quick_answers(tmp_path: Path) -> None:
    """Copilot on #2048: numbered-menu buttons would hide Kiro Crew's typed answer."""
    rig = _rig(tmp_path)
    rig.cao.terminals[WAITING]["provider"] = "claude_code"
    rig.cao.outputs[WAITING] = MENU
    rig.cao.screen_outputs[WAITING] = MENU
    got = rig.actions.prompt(WAITING)
    assert got["suggested"] == []
    assert got["prompt_token"]  # answerable with the typed answer
    assert rig.cao.reads_in_mode(WAITING, "screen") == 0
    hermes = _rig(tmp_path / "h", HERMES_OPTIONS)
    hermes.cao.terminals[WAITING]["provider"] = "claude_code"
    hermes.cao.screen_outputs[WAITING] = MENU
    assert [s["send"] for s in hermes.actions.prompt(WAITING)["suggested"]] == ["1", "2"]


# ------------------------------------------------------------------- Kiro Crew: connect timeout
def _connect_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    import cao_shelf.cao as cao_mod

    def no_connection(*args: Any, **kwargs: Any) -> Any:
        raise TimeoutError("timed out")

    monkeypatch.setattr(cao_mod.socket, "create_connection", no_connection)


@pytest.mark.parametrize(
    "not_sent, code, status, message",
    [
        (False, "cao_timeout", 504, "CAO did not answer in time"),
        (True, "cao_unreachable", 502, "CAO is not reachable"),
    ],
)
def test_connect_timeout_by_host_option(
    monkeypatch: pytest.MonkeyPatch, not_sent: bool, code: str, status: int, message: str
) -> None:
    _connect_timeout(monkeypatch)
    client = CaoClient("http://127.0.0.1:9", connect_timeout_not_sent=not_sent)
    with pytest.raises(ShelfError) as exc:
        client.health()
    e = exc.value
    assert (e.code, e.http_status, e.message, e.not_sent) == (code, status, message, not_sent)


# -------------------------------------------------------- Hermes: the profile's own init timeout
@pytest.mark.parametrize(
    "server, own, t",
    [
        (60, 300, 300),  # a profile above the server: CAO waits the profile's
        (60, 30, 60),  # below: the server's (six providers read only the server's)
        (None, 300, 300),  # an older CAO's /health without the value
        (None, 30, 60),  # and CAO's default for the server's
        (120, None, 120),  # a profile without its own
    ],
)
def test_start_waits_for_the_profiles_own_init_timeout(
    tmp_path: Path, server: Optional[int], own: Optional[int], t: int
) -> None:
    """Copilot on #2048: CAO resolves max(server, profile) (init_allowance.resolve_init_timeout)."""
    health = {} if server is None else {"provider_init_timeout": server}
    rig = _rig(tmp_path, HERMES_OPTIONS, **health)
    if own is not None:
        rig.cao.profile_details["developer"] = {"provider_init_timeout": own}
    seen = _spy(rig)
    rig.actions.start(_body())
    profile_reads = [(url, timeout) for m, url, timeout in seen if "/agents/profiles/" in url]
    assert profile_reads == [("http://127.0.0.1:9889/agents/profiles/developer", 5.0)]
    assert [timeout for m, _, timeout in seen if m == "POST"] == [float(start_timeout_seconds(t))]
    assert rig.actions.profile_start_timeout("developer") == {
        "start_timeout_seconds": start_timeout_seconds(t)
    }


def test_start_wait_when_the_profile_cannot_be_read(tmp_path: Path) -> None:
    """A profile CAO does not know (404), an odd answer or a bad value: the server's T."""
    rig = _rig(tmp_path, HERMES_OPTIONS, provider_init_timeout=120)
    assert rig.actions.start_timeout("nobody") == start_timeout_seconds(120)
    for bad in (0, "300", True, 86401):
        rig.cao.profile_details["developer"] = {"provider_init_timeout": bad}
        assert rig.actions.start_timeout("developer") == start_timeout_seconds(120)
    real = rig.cao._route

    def odd(method: str, path: str, query: Dict[str, str], body: Any) -> Any:
        if path.startswith("/agents/profiles/"):
            return 200, ["not", "a", "profile"]
        return real(method, path, query, body)

    rig.cao._route = odd  # type: ignore[method-assign]
    assert rig.actions.start_timeout("developer") == start_timeout_seconds(120)


def test_profile_name_is_quoted_and_checked(tmp_path: Path) -> None:
    rig = _rig(tmp_path, HERMES_OPTIONS)
    rig.cao.profiles.append({"name": "a b"})
    rig.cao.profile_details["a b"] = {"provider_init_timeout": 300}
    seen = _spy(rig)
    assert rig.actions.start_timeout("a b") == start_timeout_seconds(300)
    assert [url for _, url, _ in seen] == ["http://127.0.0.1:9889/agents/profiles/a%20b"]
    seen.clear()
    rig.actions.start_timeout("../health")  # a slash is quoted, never a path of its own
    assert [url for _, url, _ in seen] == ["http://127.0.0.1:9889/agents/profiles/..%2Fhealth"]
    for bad in ("", "x" * 201, "bad\x07name"):
        with pytest.raises(ShelfError) as exc:
            rig.actions.profile_start_timeout(bad)
        assert exc.value.code == "invalid_request"
    client = CaoClient("http://127.0.0.1:9889", rig.opener)
    assert (
        client.profile_init_timeout("") is None and client.profile_init_timeout("x" * 201) is None
    )


def test_start_timeout_covers_minimax_code(tmp_path: Path) -> None:
    """Copilot on #2048: MiniMax Code waits a shell wait of T, then max(120, T)
    (providers/minimax_code.py ``initialize``); the Start wait covers it, as Kimi's does."""
    for t in (1, 30, 60, 120, 600, 3600):
        assert start_timeout_seconds(t) > t + max(120, t) + 60


# ------------------------------------------------------------------ Hermes: restart-safe revisions
def _poller(tmp: Path, now: List[float], base: int = 0) -> Poller:
    cao = sup.FakeCao("busy")
    opener = sup.FakeOpener(cao)
    return Poller(
        lambda url, obs: CaoClient(url, opener, observer=obs),
        lambda: dict(DEFAULTS),
        Ledger(tmp / "ledger.json", enabled=False),
        clock=lambda: now[0],
        revision_base=base,
    )


def test_a_restarted_backend_never_answers_unchanged_to_the_last_runs_revision(
    tmp_path: Path,
) -> None:
    """Copilot on #2048: after a restart the counter began at 0 again, so a page's ``since=``
    could match a new revision and the page kept obsolete cards."""
    now = [sup.clock_of("busy").timestamp()]
    first = _poller(tmp_path / "a", now, restart_revision_base(lambda: now[0]))
    first.tick()
    for _ in range(50):  # many changes in the first run
        first._signature = ""
        first.refresh_relays()
    kept = first.shelf()["revision"]
    now[0] += 30  # the backend restarts 30 s later
    second = _poller(tmp_path / "b", now, restart_revision_base(lambda: now[0]))
    second.tick()
    assert second.shelf()["revision"] > kept
    assert "unchanged" not in second.shelf(since=kept)
    current = second.shelf()["revision"]
    assert second.shelf(since=current) == {"revision": current, "unchanged": True}
    assert len(str(restart_revision_base(lambda: 9_999_999_999))) == 12  # ?since= takes 12 digits


def test_default_revisions_start_at_one(tmp_path: Path) -> None:
    """Kiro Crew's revisions are unchanged: the first projection is revision 1."""
    now = [sup.clock_of("busy").timestamp()]
    poller = _poller(tmp_path, now)
    poller.tick()
    assert poller.shelf()["revision"] == 1
