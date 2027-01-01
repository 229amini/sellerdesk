"""Command line: python -m sellerdesk {run,check,demo}."""

from __future__ import annotations

import argparse
import logging
import sys
from dataclasses import replace

from . import __version__, dashboard
from .autoprice import AutoPrice
from .buyerid import BuyerIds
from .channels import Alert, Webhook, build_channels
from .config import Settings
from .demo import SCENES, ConsoleChannel, DemoApi
from .eldorado import EldoradoClient
from .engine import Engine, load_state, save_state
from .g2g import G2GInbox
from .ledger import Ledger
from .market import BACKGROUND, NORMAL, URGENT, CallGate, MarketApi, MarketHub
from .requests import RequestDesk
from .rivals import RivalWatch
from .stock import Stock
from .team import Team
from .thanks import ThankYou

log = logging.getLogger("sellerdesk")


def client_for(settings: Settings) -> EldoradoClient:
    if not settings.client_id or not settings.client_secret:
        sys.exit("Set ELDORADO_CLIENT_ID and ELDORADO_CLIENT_SECRET first. See docs/getting-started.md.")
    return EldoradoClient(settings.base_url, settings.client_id, settings.client_secret)


def run(settings: Settings) -> None:
    api = client_for(settings)
    channels = build_channels(settings)
    if not channels:
        log.warning("no alert channel configured: SellerDesk will only update the dashboard")
    engine = Engine(api, channels, settings, load_state(settings.state_file))
    # Eldorado counts every call from this server together, so all but the alarm loop share one line. Several
    # lines side by side ran into its rate limit. The alarm loop has its own client and never waits.
    gate = CallGate()

    def market_client(patience=NORMAL):
        return MarketApi(settings.base_url, settings.client_id, settings.client_secret, gate=gate, patience=patience)

    market_api = market_client()
    hub = MarketHub(market_api, settings, settings.market_file) if settings.market_enabled else None
    if hub:
        hub.start()
    ledger = Ledger(settings.ledger_file)
    ledger.start_sync(market_api.sales_csv)
    g2g = None
    if settings.g2g_webhook_secret and settings.g2g_webhook_url and settings.g2g_user_id:
        g2g = G2GInbox(settings.g2g_file, settings.g2g_webhook_url, settings.g2g_user_id, settings.g2g_webhook_secret)
    desk = None
    if settings.requests_enabled:
        # At the head of the line: a buyer's request must not wait behind a market sweep.
        desk_api = market_client(URGENT)
        desk = RequestDesk(desk_api, settings.requests_file, settings.requests_poll_seconds)
        desk.start()
    rivals = None
    if settings.rivals_enabled:
        # Public reads only, and the longest job, so it lets the others pass.
        rivals_api = market_client(BACKGROUND)
        rivals = RivalWatch(rivals_api, settings.rivals_file, hub.own_offers if hub else list,
                            settings.rivals_pass_minutes, star_minutes=settings.rivals_star_minutes)
        rivals.start()
    thanks = None
    if settings.thanks_talk_url:
        thanks_api = market_client()
        thanks = ThankYou(thanks_api, settings.thanks_file, settings.thanks_talk_url)
        thanks.start()
    if settings.handover_minutes > 0:
        ids_api = market_client()
        engine.buyer_ids = BuyerIds(ids_api, settings.thanks_talk_url)
        engine.buyer_ids.start()
    autoprice = None
    if settings.autoprice_enabled and hub:
        # It reads your offers from the hub and your costs from the ledger.
        autoprice_api = market_client()
        autoprice = AutoPrice(autoprice_api, settings.autoprice_file, hub.own_offers, ledger.cost_of,
                              settings.autoprice_minutes)
        autoprice.start()
    stock = None
    if settings.stock_dir:
        # Reads your inventory files; plans which game account each order comes from.
        stock = Stock(settings.stock_dir, settings.stock_file, hub.own_offers if hub else list)
        engine.stock = stock
    team = None
    webhook = next((c for c in channels if isinstance(c, Webhook)), None)
    if webhook:
        # Offers whose orders also ring your team on your alert server, and who took each order.
        team = engine.team = Team(settings.team_file, ledger, webhook.members,
                                  offers=hub.own_offers if hub else list, rename=webhook.rename)
        webhook.use_team(team)
    if settings.dashboard_port:
        dashboard.start(engine, settings.dashboard_host, settings.dashboard_port, settings.dashboard_token,
                        market=hub, ledger=ledger, g2g=g2g, desk=desk, rivals=rivals, thanks=thanks,
                        autoprice=autoprice, stock=stock, team=team)
    engine.run(save=lambda state: save_state(settings.state_file, state))


def check(settings: Settings) -> None:
    """Touch every dependency once and report. Reads your account, changes nothing."""
    api = client_for(settings)
    print(f"Open orders:       {len(api.orders('Paid'))}")
    print(f"Disputed orders:   {len(api.orders('Disputed'))}")
    print(f"Unread notices:    {len(api.unread_notices())}")
    print(f"Sales in 7 days:   {len(api.sales_since(7 * 86400))}")
    channels = build_channels(settings)
    if not channels:
        print("Channels:          none configured")
    failed = False
    for channel in channels:
        try:
            channel.send(Alert("system", 5, "SellerDesk test", "If you can read this, this channel works."))
            print(f"{channel.name + ':':<19}test sent")
        except Exception as error:
            failed = True
            print(f"{channel.name + ':':<19}FAILED: {error}")
    sys.exit(1 if failed else 0)


def demo(settings: Settings, scene: str, host: str, port: int) -> None:
    engine = Engine(DemoApi(scene), [ConsoleChannel()], settings)
    dashboard.start(engine, host, port, "")
    print(f"Demo running: open http://127.0.0.1:{port}  (scene: {scene}, Ctrl+C to stop)")
    engine.run()


def main() -> None:
    parser = argparse.ArgumentParser(prog="sellerdesk", description="Order alarms for Eldorado.gg sellers.")
    parser.add_argument("--version", action="version", version=__version__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run", help="watch your account until stopped")
    commands.add_parser("check", help="test your credentials and send a test alert to each channel")
    demo_parser = commands.add_parser("demo", help="run the dashboard against a fake account")
    demo_parser.add_argument("--scene", choices=sorted(SCENES), default="hurry")
    demo_parser.add_argument("--host", default="127.0.0.1")
    demo_parser.add_argument("--port", type=int, default=8787)
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    settings = Settings.from_env()
    if args.command == "run":
        run(settings)
    elif args.command == "check":
        check(settings)
    else:
        demo(replace(settings, poll_seconds=3), args.scene, args.host, args.port)


if __name__ == "__main__":
    main()
