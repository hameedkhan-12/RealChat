# Voice notes

Buyers in Pakistan often send WhatsApp voice notes instead of typing,
mostly in Urdu mixed with English. RealChat turns each inbound voice note
into text so the team can read it in the inbox and the AI agent can answer it.

## How it works

1. The WhatsApp webhook stores the voice note as usual (`[Voice message]`).
2. After Meta gets its 200, the audio is downloaded from Meta (capped at
   16 MB) and sent to the speech-to-text provider.
3. The transcript is saved on the message (`metadata.content.transcript`) and
   becomes the message text: `[Voice message] <what they said>`. Search,
   lead previews and the agent read that text.
4. Only then does the AI agent run, so it answers the words, not the label.
   It is told that transcripts can mishear names and numbers, and to ask
   the buyer to type when a note is unclear.
5. The inbox shows the transcript under the player, with its language.

A failed transcription never blocks a reply: the message keeps
`[Voice message]`, the inbox says it couldn't be transcribed, and the agent
asks the buyer to type it. A message is transcribed at most once.

## Setup

| Variable | Meaning |
| --- | --- |
| `SONIOX_API_KEY` | Turns voice notes on with Soniox (default model `stt-async-v6`, about $0.10 per audio hour). |
| `SONIOX_MODEL` | Optional model override. |
| `TRANSCRIBE_API_KEY`, `TRANSCRIBE_BASE_URL`, `TRANSCRIBE_MODEL` | Used when there is no Soniox key: any OpenAI-compatible `/audio/transcriptions` endpoint (OpenAI `gpt-4o-transcribe`, Groq Whisper). |

With neither key, voice notes stay audio only. `/admin` system status shows
whether voice notes are on.

## Privacy

The audio goes to the provider only for transcription. With Soniox, the
uploaded file and the transcription are deleted right after the text is
read. Mention speech-to-text processing in your privacy notice.
