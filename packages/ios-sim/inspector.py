"""Frame WebKit inspector plists on a single simulator socket. No TCP listener."""
import asyncio
import json
import plistlib
import sys
import uuid
from typing import Any

async def bridge(path: str) -> None:
    reader, writer = await asyncio.open_unix_connection(path)
    commands = asyncio.StreamReader(limit=16 << 20)
    await asyncio.get_running_loop().connect_read_pipe(
        lambda: asyncio.StreamReaderProtocol(commands), sys.stdin.buffer
    )
    conn = str(uuid.uuid4()).upper()
    sender = str(uuid.uuid4()).upper()
    page: dict[str, Any] = {}

    def send(name: str, **fields: Any) -> None:
        payload = plistlib.dumps({
            "__selector": f"_rpc_{name}:",
            "__argument": {"WIRConnectionIdentifierKey": conn, **fields}
        }, fmt=plistlib.FMT_BINARY)
        writer.write(len(payload).to_bytes(4, "big") + payload)

    async def receive() -> None:
        while True:
            size = int.from_bytes(await reader.readexactly(4), "big")
            if not 0 < size <= 32 << 20:
                raise ValueError("Invalid inspector frame")
            packet = plistlib.loads(await reader.readexactly(size))
            args = packet["__argument"]
            name = packet["__selector"]
            if name == "_rpc_reportConnectedApplicationList:":
                for app in args["WIRApplicationDictionaryKey"]:
                    send("forwardGetListing", WIRApplicationIdentifierKey=app)
            elif name == "_rpc_applicationConnected:":
                send("forwardGetListing", WIRApplicationIdentifierKey=args["WIRApplicationIdentifierKey"])
            elif name == "_rpc_applicationSentListing:":
                for item in args["WIRListingKey"].values():
                    print(json.dumps({"page": item.get("WIRPageIdentifierKey"),
                                      "app": args["WIRApplicationIdentifierKey"],
                                      "url": item.get("WIRURLKey", "")}), flush=True)
            elif name == "_rpc_applicationSentData:" and args.get("WIRDestinationKey") == sender:
                data = args["WIRMessageDataKey"]
                print(json.dumps(json.loads(data)), flush=True)

    async def transmit() -> None:
        while line := await commands.readline():
            msg = json.loads(line)
            if "page" in msg:
                page.update(WIRApplicationIdentifierKey=msg["app"],
                            WIRPageIdentifierKey=int(msg["page"]), WIRSenderKey=sender)
                send("forwardSocketSetup", **page, WIRMessageDataTypeChunkSupportedKey=0)
            else:
                send("forwardSocketData", **page, WIRSocketDataKey=line.strip())
            await writer.drain()

    send("reportIdentifier")
    try:
        done, pending = await asyncio.wait(
            [asyncio.create_task(receive()), asyncio.create_task(transmit())],
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
        for task in done:
            task.result()
    finally:
        writer.close()
        await writer.wait_closed()

if __name__ == "__main__":
    asyncio.run(bridge(sys.argv[1]))
