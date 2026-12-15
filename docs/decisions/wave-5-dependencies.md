# Wave 5 dependencies

Use the MCP SDK for protocol negotiation and transports, playwright-core for browser control and PostCSS for CSS parsing. They keep protocol and syntax handling in maintained libraries. Hand-written implementations would duplicate that work. The SDK and parser are dependencies. Applications supply the browser engine. Stylelint is an optional peer for the plugin. Its 16.x line supports the Node 22.18 floor, while 18.2 requires at least 22.22.2 on Node 22.

The workspace catalog pins the tested versions. The SDK, parser and Stylelint use MIT licenses. playwright-core uses Apache-2.0. Keep the adapters behind their package interfaces so callers can supply an engine or use the guard without a linter. The initial install added 195 packages and removed three, including development dependencies. The initial pnpm audit reported zero advisories.

Stop the trial if the install fails the supply-chain checks, a required runtime cannot use the package, or the real adapter cannot meet its contract. Revisit the pins on a security advisory, a change to the supported runtime range or a failure of the transport, browser or lint contracts.
