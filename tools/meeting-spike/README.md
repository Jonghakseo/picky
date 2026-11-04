# 회의 기록 모드 0단계 스파이크

[`docs/meeting-mode-plan.md`](../../docs/meeting-mode-plan.md) 6절 0단계의 측정 도구다. 제품 코드가 아니다. 화면 녹화와 마이크 권한이 있는 프로세스(예: Picky가 띄운 터미널·agentd 아래)에서 실행한다. 녹음에는 macOS 15 이상, Apple 전사에는 macOS 26 이상이 필요하다.

```bash
mkdir -p /tmp/meetingspike
swiftc -O tools/meeting-spike/meeting-spike.swift -o /tmp/meetingspike/meeting-spike
```

- `record --seconds <n> --out <dir>`: ScreenCaptureKit으로 시스템 오디오와 마이크를 두 트랙으로 녹음한다. 끝나면 트랙을 시작 시각으로 맞추고, 보관 형식(AAC 16kHz 모노 32kbps) `system.m4a`, `mic.m4a`와 전사 입력 `mix.wav`를 만든다. `*.caf`는 녹음 원본(48kHz Float32)이라 크다.
- `import <파일> --out <dir>`: 녹음 파일 하나를 `audio/original.<ext>`로 복사하고 SHA-256과 `mix.wav`를 만든다. AVFoundation이 여는 오디오와 영상의 첫 오디오 트랙을 받는다.
- `transcribe <dir> --engine apple|groq [--model whisper-large-v3-turbo] [--prompt "이름, 용어"] [--keychain] [--chunk-seconds 600] [--rpm 5]`: `transcripts/<engine>.json`과 `.md`를 쓴다. 녹음한 회의면 조각마다 "me/them"을 붙인다. Groq은 `GROQ_API_KEY`를 쓰고, `--keychain`이면 Picky 설정에 저장한 키를 읽는다(macOS가 허용을 물을 수 있다). 보낸 초, 과금 초(조각당 최소 10초), 요청 수를 기록한다. Groq 조각은 기본 10분이고 `--chunk-seconds 0`이면 통째로 AAC로 보낸다(25MB, 약 85분까지). `--chunk-seconds`를 주면 결과 이름에 `-whole`, `-600s`가 붙는다. 분당 요청은 `--rpm`(기본 5)까지, 429는 10초부터 두 배씩 2분까지 기다린다. 조각마다 `*.progress.json`에 저장하므로 멈춘 뒤 같은 명령을 다시 실행하면 이어서 한다. Groq 한도는 받아쓰기와 같이 쓰므로, 긴 녹음은 한 시간에 한 번씩만 돌린다.
- `analyze <dir>`: 시스템 오디오가 마이크에 얼마나 늦게, 얼마나 크게 다시 들어가는지(`echo.json`).
- `score <dir> --reference <txt>`: 정답 글과 비교한 글자 오류율(CER, 공백과 문장부호 제외).

`probes.swift`는 기획서 8.6의 기술 점검용이다. 빌드는 `swiftc -O tools/meeting-spike/probes.swift -o /tmp/meetingspike/probes`.

- `write-forever <파일>`과 `readable <파일>...`: 녹음 중 강제 종료 시험. 확장자로 형식을 고른다(`.m4a`, `.caf`, `.aac`는 AAC, `.wav`, `.pcm.caf`는 LPCM). 다른 셸에서 `kill -9`로 끊고 `readable`로 읽힌 길이를 본다.
- `live <파일> [--fast]`: 파일을 100ms 버퍼로 실시간처럼 SpeechAnalyzer에 넣고, 갱신마다 화면에 보일 글자 수를 출력한다.
- `vocab <파일> --context "a,b"`: SpeechTranscriber와 DictationTranscriber를 어휘 힌트 있을 때와 없을 때로 비교한다.
- `mic-users`: 지금 마이크 입력을 쓰는 프로세스.
- `engine-tap <초> [--vpio]`: 받아쓰기처럼 AVAudioEngine으로 마이크를 받는다. `--vpio`는 회의 앱처럼 음성처리를 켠다.

회의 폴더는 기획서 5.1의 구조를 따른다(`audio/`, `transcripts/`, `meeting.json`). 실제 회의 녹음은 개인 정보이므로 저장소에 넣지 않는다.
