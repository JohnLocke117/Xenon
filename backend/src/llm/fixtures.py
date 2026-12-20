"""Deterministic response texts for developing the chat interface."""

FIXTURES = {
    "default": "I can help you think that through. What outcome are you aiming for?",
    "short": "Happy to help! Let’s start with one small step. ✨",
    "technical": """# How streaming works

The server sends each piece of text as it becomes available. The client adds it to
the visible response while keeping the network connection open.

## Transport

A chunk of network data can contain part of a line, exactly one line, or several
lines. Buffer incomplete lines until the delimiter arrives. Decode bytes
incrementally so a Unicode character split across packets is still reconstructed.

## Completion

A terminal event tells the client whether the response completed or was cut short.
If the connection closes without that event, keep any text already received and
tell the user the connection ended early.

## Cancellation

Closing the connection should cancel work upstream. An asynchronous delay yields
control to other requests until the scheduler wakes it or cancels it.
""",
    "mixed": r"""# Streaming notebook 🧪

Here’s some Unicode: café, 日本語, and 👋.

1. Read the input.
2. Process every `delta`.
   - Keep whitespace.
     - Preserve indentation.

```python
def double(value: int) -> int:
    return 2 * value
```

| Item | Count |
| --- | ---: |
| Chunks | 3 |

Inline math: $a^2 + b^2 = c^2$.

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

> Keep the original text intact.

See the [Markdown guide](https://www.markdownguide.org/).
""",
}
