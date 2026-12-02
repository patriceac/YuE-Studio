"""Report LAN YuE Remote endpoints over JSON lines."""
import json
import time
from zeroconf import ServiceBrowser, ServiceListener, Zeroconf, IPVersion


class Listener(ServiceListener):
    def add_service(self, zc, kind, name):
        info = zc.get_service_info(kind, name, timeout=2500)
        if info and info.parsed_addresses():
            print(json.dumps(dict(name=name.removesuffix("." + kind), host=info.parsed_addresses()[0],
                                  port=info.port)), flush=True)

    update_service = add_service

    def remove_service(self, zc, kind, name):
        print(json.dumps(dict(name=name.removesuffix("." + kind), host=None)), flush=True)


if __name__ == "__main__":
    with Zeroconf(ip_version=IPVersion.V4Only) as zc:
        browser = ServiceBrowser(zc, "_yuestudio._tcp.local.", Listener())
        while True:
            time.sleep(60)

