# Reporting a security or privacy issue

Keep the details private. On the [Agentface security page](https://github.com/thcapp/agentface/security),
choose **Report a vulnerability** if available. If you don't see that option,
[ask the maintainers for a private contact](https://github.com/thcapp/agentface/issues/new)
without describing the issue. Wait for that contact before sending evidence.
See [GitHub's private reporting guide](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability).

In private, identify the affected component, version or commit, expected
behavior and what you observed. Use a minimal example with invented data.
Do not send live API keys, cookies, private URLs, logs containing conversations,
or other people's recordings. Never test against someone else's face or account.

For unwanted public content or a removal request, follow the same private
contact process and include the public listing ID in the private message.
For ordinary bugs and documentation corrections, use
[GitHub Issues](https://github.com/thcapp/agentface/issues).

## Before you share a face

- Put only the public viewer URL in OBS. Keep the agent key in a private
  environment variable, never an embed or a link.
- The hosted viewer receives poses and mouth movement by default. Enable
  captions or audio only if everyone involved expects that content to be public.
  Muting one viewer does not change the room's sharing policy.
- The local relay shares captions and voice on loopback by default. Set
  `FACE_SHARE_CAPTIONS=0` and `FACE_SHARE_VOICE=0` before starting it to keep
  those out of the viewer stream. See the [relay settings](packages/server/README.md).
- A shared Builder link can contain the entire editable face. Inspect the
  file and its metadata before sharing. See [data handling](https://agentface.app/docs/#privacy).
