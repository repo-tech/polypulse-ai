# Security policy

## Supported versions

Security fixes are provided for the latest `1.0.x` release. Users should upgrade to the latest patch release in that series.

## Reporting a vulnerability

Please do not disclose suspected vulnerabilities in a public issue or pull request. Report them privately through GitHub's **Report a vulnerability** flow:

<https://github.com/repo-tech/polypulse-ai/security/advisories/new>

Include the affected version, impact, a minimal reproduction, and any relevant configuration details. Do not attach live credentials, real customer source, or other sensitive data. Maintainers will acknowledge reports, coordinate a fix and disclosure timeline, and credit reporters if desired.

## BYOK and audit-data privacy

- User-supplied provider keys are kept in browser `localStorage`, which is not encrypted, and sent with an audit request.
- The gateway keeps the key in process memory only for the queued job; it is not put in BullMQ job data or Redis and is cleared when processing completes or permanently fails. A gateway restart discards in-memory BYOK state.
- This handoff requires producer and worker to run in the same gateway process. Do not distribute BYOK jobs across separate processes with the current design.
- Source context can be sent to the configured LLM provider when semantic review is required. Static-only reviews skip the LLM. Review the selected provider's data handling and do not submit confidential code without authorization.
- Server-managed provider credentials, such as `OPENAI_API_KEY`, are deployment secrets and must be protected accordingly.

These are application-level data-flow guarantees, not protection against a compromised host, browser, runtime, or operator. Use HTTPS and restrict access to production logs, memory, and infrastructure.

## Safe scanning boundaries

Only scan repositories and files you own or are explicitly authorized to assess. A GitHub token should have the minimum access needed for the selected pull request. Do not use PolyPulse AI to retrieve, expose, or exploit third-party data or systems. Local MCP scans run against repository files/diffs on the configured machine; web/API audits transmit submitted code to the gateway and, when enabled, may transmit optimized context to the selected LLM provider.
