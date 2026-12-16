# GitHub 연결과 PR 지켜보기 기획서

- 버전: 1.0
- 작성일: 2026-11-02 (KST)
- 상태: [10절](#10-범위와-단계)의 1단계와 2단계를 구현했다(2026-11-02~03). 빠진 것은 2단계의 PWA 칩과 팝오버, 4.6의 "Pickle의 `gh` 인증 오류 아래 연결하기"다. 3단계는 구현하지 않았다. 구현 결정과 이 문서와 다르게 한 부분은 [11절](#11-구현-기록)에 있다.
- 코드 조사 기준: Picky `b5b7e669a`

이 문서는 확정한 결정과 구현 기록이다. 남은 범위(위의 빠진 것과 3단계)의 구현, 앱 재실행, 배포를 요청하지 않는다. 남은 범위는 사용자가 따로 요청할 때 아래 결정과 단계를 따른다. 시안은 7절의 렌더 갤러리로 함께 검토한다.

## 1. 왜 필요한가

코딩 Pickle은 이미 `gh`로 PR을 만들고, 코멘트를 달고, CI를 확인한다. 빈 곳은 그 뒤다. Pickle이 PR을 올리고 끝나면 리뷰 코멘트나 CI 실패가 와도 아무도 Pickle을 깨우지 않는다. 사용자가 GitHub 알림을 보고, 그 PR을 맡았던 Pickle을 찾아, 코멘트를 옮겨 붙여야 한다. 지금은 일부 사용자가 세션 크론과 guard 스크립트로 이 감시를 손수 만들어 쓴다(`agentd/src/features/cron-jobs/cron-job-store.test.ts`의 `pr6128-watch`처럼 guard 오류가 수백 번 쌓인 고아 잡도 생긴다).

DeepSeek의 super-agent 프로토타입(`deepseek-ai/dsh-superagent-prototype`, 그 저장소의 `<repo>/docs/001-domain.md`, `<repo>/docs/003-execution.md`)은 이 문제를 구독(Subscription)으로 푼다. 작업 단위가 자기 PR 스레드를 구독하고, 사람의 리뷰 코멘트는 끝난 작업도 다시 깨우며, 봇과 CI 메시지는 살아 있는 작업에만 맥락으로 들어간다. 이 문서는 그 구조를 사용자 한 명의 로컬 환경에 맞게 옮긴다. 팀 봇용 권한 모델(허용 목록, admission 테이블, Policy 버전)은 가져오지 않는다.

Hub > 통합에는 Notion과 Google Workspace 카드만 있고 GitHub가 없다. GitHub 카드를 두고, 그 카드가 연결되면 PR 지켜보기를 켤 수 있게 한다.

## 2. 확정한 결정

| 항목 | 결정 |
| --- | --- |
| 인증 | 사용자 환경의 `gh` 로그인을 그대로 쓴다. Picky 자체 GitHub OAuth 앱과 토큰 저장은 두지 않는다. 감시와 Pickle의 작업이 같은 인증을 쓰므로 "Pickle은 되는데 감시는 안 된다"가 생기지 않고, 조직의 서드파티 OAuth 앱 제한도 대개 피한다. |
| 대상 사용자 | GitHub 기능을 주로 쓰는 쪽은 개발자이고, 대부분 `gh`가 이미 있다. 비개발자는 카드의 안내를 따라 버튼만 눌러 `gh` 준비와 로그인을 끝낸다(4절). |
| `gh`가 없을 때 | Picky가 GitHub 공식 릴리스의 `gh`를 내려받아 Picky 폴더에 둔다. Homebrew와 관리자 암호를 요구하지 않는다(4.2). |
| 로그인 | 터미널 없이 카드 안에서 끝낸다. Host가 `gh auth login --web`을 돌리고, 일회용 코드를 카드에 보여 주고, 브라우저는 앱이 연다(4.3). 토큰은 `gh`가 저장하고 Picky는 저장하지 않는다. |
| 역할 분리 | 감시(알림, 리뷰, CI 조회)는 `gh`의 활성 계정 하나로 한다. 작업(push, PR 생성, 코멘트)은 지금처럼 Pickle이 그 폴더의 `gh`와 git을 쓴다. 폴더마다 계정이 다른 설정은 작업 쪽에만 영향을 준다(3절). |
| 지원 호스트 | 1단계는 `github.com`만. GitHub Enterprise Server와 `ghe.com`은 열린 질문(9절). |
| 감시 방식 | PR마다 폴링하지 않고 GitHub 알림 피드 하나를 `If-Modified-Since`로 본다. 알림이 온 PR만 자세히 읽는다(5.2). |
| 지켜보기와 자동관리 | 지켜보기는 Picky가 PR의 변화를 감지해 칩과 팝오버에 표시하는 것이다. 모델을 쓰지 않는다. 자동관리는 그 변화를 Pickle(모델)에게 넘기는 것으로, PR마다 켜는 선택 기능이다. 기본은 꺼짐이다(5.3). |
| 설정 위치 | 통합 카드의 "PR 지켜보기"는 전체 스위치다. 끄면 새 PR 자동 연결, 새 활동 알림, 자동관리가 멈춘다. 이미 지켜보는 PR의 배지(리뷰·CI·병합 상태)는 계속 갱신한다. 오래된 CI 결과를 보고 병합하지 않게 하려는 것이다. 다시 켜면 다음 회차에 브랜치를 다시 보고 그사이 열린 PR을 붙인다. PR마다의 "이 PR 자동관리"와 대응 방식은 그 Pickle의 HUD에서 정한다(5.5). |
| HUD PR 배지 | 상태 글자("PR 열림")만 보이던 배지를 번호, 리뷰 상태, CI 상태를 함께 보이는 칩으로 바꾸고, 누르면 리뷰·CI·지켜보기 팝오버를 연다(5.5). |
| 팝오버의 PR 동작 | 병합(자동 병합 포함), 브랜치 최신화, 리뷰 다시 요청을 팝오버에서 한다. 사용자가 누를 때만 실행하고, 병합은 같은 자리에서 한 번 더 확인한다. Pickle이 스스로 부르는 도구로는 열지 않는다(5.6). |
| 용어 | 사용자 화면의 이름은 오늘(2026-11-03) 기준 한국어 "PR 지켜보기", 영어 "Watch PRs"다. 처음에는 "PR 따라가기"(Follow PRs)였고, 이 문서와 가이드의 옛 문장이 그 이름을 인용하면 과거의 이름이다. 코드 식별자(`follow`, `followed`, `pr_follow`)는 그대로 둔다. |
| 저장 | 지켜보는 PR과 감시 위치는 Host의 `picky.db`에 둔다. 쓰는 쪽은 Host 하나다(6절). |
| 미룬 것 | Pickle의 구조화된 종료 보고(`pickle_report`: ready, blocked, failed, dropped). 깨어난 Pickle이 할 일이 없을 때 조용히 끝나게 하는 장치라 2단계의 소음을 줄이지만, 이 기획과 따로 진행한다. |

## 3. 감시하는 계정과 작업하는 계정

`gh`의 인증은 호스트별로 저장된다. 한 호스트에 계정을 여러 개 둘 수 있지만 활성 계정은 하나이고, `gh auth switch`가 전역으로 바꾼다([gh auth switch](https://cli.github.com/manual/gh_auth_switch)). 폴더마다 계정이 달라지는 것은 `gh` 밖의 설정 때문이다. direnv 등이 폴더별로 `GH_TOKEN`이나 `GH_CONFIG_DIR`을 넣거나([gh environment](https://cli.github.com/manual/gh_help_environment)), git이 SSH 키나 `includeIf`로 폴더마다 다른 push 계정을 쓴다.

| 역할 | 계정 | 폴더 영향 | 관리 |
| --- | --- | --- | --- |
| 감시 | `gh`의 `github.com` 활성 계정 | 없음 | GitHub 카드. Host가 사용자 홈에서 `GH_TOKEN`, `GITHUB_TOKEN`, `GH_CONFIG_DIR` 없이 `gh`를 실행한다 |
| 작업 | 그 폴더 환경이 정한 계정 | 있음 | 지금과 같다. Picky는 Pickle의 `gh`와 git 인증을 바꾸지 않는다 |

감시는 사람을 따라가고 폴더를 따라가지 않는다. 그래서 연결 카드는 하나로 충분하다. Host가 감시용 `gh`를 돌릴 때 위 환경 변수를 지우는 이유는, 앱이 어떤 셸에서 실행됐는지에 따라 감시 계정이 달라지지 않게 하기 위해서다.

## 4. 연결 카드

Hub > 통합의 서비스 카드 목록(`Picky/Hub/Plugins/PickyHubConnectorsSection.swift`)에 GitHub 카드를 더한다. 카드는 상태마다 할 일 하나만 보여 준다.

| 상태 | 판별 | 상태 줄 | 주 버튼 |
| --- | --- | --- | --- |
| `gh` 없음 | 4.1의 탐색 실패 | GitHub 도구가 필요해요 | GitHub 준비하기 |
| 준비 중 | 내려받기·확인 진행 | 진행률 | 취소 |
| 로그인 필요 | `gh auth status --json hosts`에 `github.com`의 성공한 활성 계정이 없음 | GitHub 계정으로 로그인해 주세요 | GitHub 로그인 |
| 로그인 중 | 4.3 진행 | 일회용 코드와 남은 시간 | 취소 |
| 권한 부족 | 활성 계정의 `scopes`에 `repo`가 없음 | 비공개 저장소 PR을 읽을 권한이 없어요 | 권한 추가 |
| 연결됨 | 위 조건을 모두 통과 | 연결됨 · @계정 | 없음. PR 지켜보기 켜기·끄기 |

- 카드의 보조 줄에 지금 쓰는 `gh`의 출처를 작게 적는다("Homebrew의 gh", "Picky가 받은 gh"). 문제가 생겼을 때 사용자가 어느 `gh`인지 알 수 있게 한다.
- 연결 해제 버튼은 두지 않는다. 로그아웃은 Picky가 아니라 `gh`의 일이고, Picky가 `gh auth logout`을 대신하면 Pickle의 작업까지 끊긴다. 대신 "PR 지켜보기"를 끌 수 있다.
- 연결 카드의 판별은 카드가 보일 때와 앱이 활성화될 때 한다. `gh auth status`는 네트워크로 토큰을 확인하므로 매 렌더마다 부르지 않는다.

### 4.1 `gh` 찾기

다음 순서로 찾고, 먼저 찾은 것을 쓴다.

1. 사용자 로그인 셸의 `PATH`
2. `agentd/src/platform/tool-path.ts`의 `extraToolDirectories()` (`/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `/bin`). Finder에서 실행한 앱은 `PATH`에 Homebrew 경로가 없을 수 있다.
3. Picky가 받은 사본 `<app support>/Tools/gh/<version>/bin/gh`

사용자가 나중에 Homebrew로 `gh`를 설치하면 그쪽이 자연스럽게 우선한다. Host의 저장소 질의(`agentd/src/host/repository/process-runner.ts`)와 감시가 같은 탐색 결과를 쓴다.

1, 2에서 찾은 `gh`가 `MIN_GH_VERSION`(2.81.0, `gh auth status --json`이 들어온 버전, `agentd/src/host/github/gh-pins.ts`)보다 오래됐으면 건너뛰고 다음 후보를 본다. 그런 `gh`는 로그인 상태를 읽지 못해 카드가 "gh를 업데이트하세요"에서 멈추기 때문이다. Picky 사본이 없으면 카드가 버튼을 기다리지 않고 바로 내려받는다. 실패하면 카드에 실패와 다시 시도 버튼이 보이고, 저절로는 한 시간 안에 다시 시도하지 않는다. 사용자의 `gh`는 건드리지 않는다. 버전은 `gh --version`으로 읽고 파일이 바뀔 때까지 기억한다. 버전을 읽지 못한 `gh`는 그대로 쓴다.

### 4.2 GitHub 준비하기 (내려받기)

- GitHub 공식 릴리스(`cli/cli`)의 `gh_<version>_macOS_arm64.zip`(Intel이면 `amd64`)을 내려받는다. 크기는 압축 14MB, 풀면 실행 파일 37MB다(v2.103.3 기준).
- 확인 두 가지를 모두 통과해야 쓴다.
  1. 같은 릴리스의 `gh_<version>_checksums.txt`와 SHA256이 같다.
  2. `codesign --verify --strict -R='anchor apple generic and certificate leaf[subject.OU] = "VEKTX9H2N7"'`가 통과하고, 서명의 Team ID가 GitHub의 `VEKTX9H2N7`이다. Team ID는 서명 안의 글자일 뿐이라 같은 OU를 단 자체 서명 인증서도 흉내 낼 수 있다. 요구 조건(requirement)은 Apple의 인증서 사슬과 GitHub의 인증서를 함께 요구하므로 그런 사본은 걸러진다.
- 버전과 zip의 SHA256은 Picky 소스에 고정한다. Node 런타임을 고정하는 방식(`scripts/fetch-node-runtime.sh`, `agentd/package.json#engines.node`)과 같다. 고정한 버전은 Picky 릴리스 때 올린다. 받은 사본이 Picky가 고정한 버전보다 오래됐으면 다음에 카드를 열 때 새 버전으로 바꾼다.
- 앱 번들에 넣지 않는다. 대부분의 개발자에게는 이미 있고, 앱 용량을 40MB 가까이 늘린다.
- 받은 사본은 사용자 셸의 `PATH`를 바꾸지 않는다. Picky 런타임의 `PATH`에만 넣는다(메인과 Pickle, Task worker). 사용자가 터미널에서도 쓰고 싶으면 카드의 도움말이 Homebrew 설치를 안내한다.
- 내려받기 실패, 확인 실패는 그대로 실패로 보여 주고 다시 시도 버튼을 둔다. 확인에 실패한 파일은 지운다.

### 4.3 GitHub 로그인

Host가 다음 명령을 사용자 홈에서 실행한다.

```text
gh auth login --web --hostname github.com --git-protocol https --skip-ssh-key
```

- TTY 없이 실행하면 `gh`가 Enter 입력을 기다리지 않고 stderr에 `! First copy your one-time code: XXXX-XXXX`와 `https://github.com/login/device`를 쓴 뒤 승인을 기다린다(8절에서 확인). Host는 이 두 줄을 읽어 앱에 넘긴다.
- 카드는 코드를 크게 보여 주고 "코드 복사"와 "GitHub 열기" 버튼을 둔다. GitHub 열기는 코드를 복사하고 브라우저를 연다. 앱이 `gh`가 브라우저를 열지 못하게 `GH_BROWSER`를 막아 두므로, 브라우저를 여는 쪽은 언제나 앱이다(사용자가 버튼을 눌렀을 때만).
- 제한 시간은 Google 연결과 같은 5분이다(`connectors-service.ts`의 로그인 진행). 시간이 지나거나 취소하면 프로세스를 끝낸다.
- 성공하면 `gh`가 토큰을 macOS 키체인에 저장한다. Picky는 토큰을 읽지도 저장하지도 않는다. 감시는 언제나 `gh api`를 통해 한다.
- `--git-protocol https`는 `gh`가 git 인증까지 맡게 한다. 이미 SSH로 push하는 개발자는 이 화면을 보지 않는다(이미 연결됨). 처음 설정하는 사용자에게는 HTTPS가 키 생성 없이 바로 된다.
- 로그인 완료 뒤 "Pickle이 이 계정으로 push하게 하기"를 따로 묻지 않는다. `gh auth login`이 HTTPS를 고르면 git 자격 증명 도우미 설정까지 끝낸다고 알고 있으나 확인하지 않았다(9절).

### 4.4 권한 추가

`gh auth login`의 기본 범위는 `repo`, `read:org`, `gist`라서 웹 로그인 사용자는 이 상태를 거의 보지 않는다. `--with-token`으로 좁은 토큰을 넣은 사용자에게만 나타난다. 버튼은 `gh auth refresh --hostname github.com --scopes repo`를 4.3과 같은 방식으로 돌린다. TTY 없이 같은 출력이 나오는지는 확인하지 않았다(9절).

환경 변수의 fine-grained 토큰은 알림 API가 받지 않는다([REST notifications](https://docs.github.com/en/rest/activity/notifications)). Host는 감시용 `gh`에서 이 변수를 지우므로(3절) 이 경우가 감시를 막지 않는다.

### 4.5 계정이 바뀔 때

감시 루프는 조회할 때마다 활성 계정의 로그인을 확인한다. 계정이 바뀌면 감시 위치(6절)를 그 계정으로 새로 시작하고, 카드 상태 줄에 "@new 계정으로 바뀌었어요"를 한 번 보여 준다. 지켜보는 PR 목록은 유지한다. 새 계정이 읽을 수 없는 PR은 그 PR 행에 "이 계정으로 볼 수 없어요"로 표시하고 감시에서 뺀다.

### 4.6 대화에서 시작하기

비개발자가 GitHub를 처음 만나는 곳은 대개 카드가 아니라 작업 중이다.

- "깃헙 연결해 줘"라고 하면 메인 에이전트가 Hub의 GitHub 카드를 연다. 메인 에이전트가 로그인 과정을 대신 진행하지 않는다.
- Pickle이 `gh` 명령에서 인증 오류(`gh auth login`을 하라는 메시지, 종료 코드 4)를 만나면, 그 도구 결과 아래에 "GitHub 연결이 필요해요 [연결하기]"를 보여 준다. 누르면 GitHub 카드가 열린다. 판별은 도구 결과의 정해진 문구로 하고, 모델의 판단에 기대지 않는다.

## 5. PR 지켜보기

### 5.1 PR과 Pickle 잇기

- **자동.** Pickle의 작업 폴더가 git worktree이고, 그 브랜치에서 열린 PR이 있으면 이 Pickle이 그 PR을 지켜본다. 판별은 HUD의 PR 배지가 이미 하는 Host 질의(`agentd/src/host/repository/pull-request-query.ts`)를 쓴다. DSH가 브랜치 이름으로 PR을 작업에 묶는 것과 같은 방식이다.
- **직접.** "PR #812 지켜봐 줘"처럼 말하면 Pickle이 남이 만든 PR이나 다른 저장소의 PR도 지켜볼 수 있다. 도구는 `pr_follow`, `pr_unfollow` 두 개로, Pickle 런타임에만 둔다.
- 한 PR은 한 Pickle만 지켜본다. 다른 Pickle이 지켜보는 PR을 지정하면 옮길지 묻는다.
- 자동관리는 Pickle 카드의 PR 칩을 눌러 여는 팝오버에서 켜고 끈다(5.5). 같은 스위치와 대응 방식, PR 메모는 `picky pr-auto-manage <pickle> [on|off] [--style] [--note] [--pr]`(Pickle 안에서는 `--self`)로도 바꾼다. 팝오버와 같은 `githubSetAutoManage`를 보내므로 켤 때 멈춤이 풀리고 서 있는 것이 한 번 넘어가는 것도 같다. 상태 인자 없이 실행하면 지금 설정을 보여 준다. 통합 카드의 목록은 전체를 훑어보는 곳이고, 행을 누르면 그 Pickle이 열린다.
- **PR과의 연결 끊기.** 브랜치로 자동 연결된 PR이 이 Pickle과 상관없을 때가 있다(남이 같은 브랜치 이름으로 연 PR, 이어받기 전의 옛 PR). 팝오버 아래쪽의 "PR과의 연결 끊기"로 이 Pickle과 PR의 연결을 끊는다. 자동관리 토글과 다르다. 자동관리를 끄면 칩, 새 활동 점, 리뷰·CI 표시는 그대로이고 Pickle에게만 넘기지 않는다. 연결을 끊으면 이 Pickle의 칩, 새 활동 점, 자동관리, 감시가 모두 사라진다.
  - 끊은 연결은 `(sessionId, 저장소, 번호)`로 기억한다. 같은 PR은 브랜치가 맞아도 다시 자동 연결하지 않는다. 같은 브랜치에 새 PR(다른 번호)이 열리면 그 PR은 자동 연결한다.
  - 연결을 끊은 뒤 그 PR 링크는 맥락 상세(맥락 줄의 ▾)의 링크 목록에 일반 링크로 남고, 옆에 "다시 연결"을 둔다. 대화에서 "PR #812 다시 연결해 줘"라고 해도 된다(`pr_follow`).
  - 끊을 때 확인은 묻지 않는다. 바로 되돌릴 수 있고 GitHub에는 아무것도 바뀌지 않기 때문이다. 대신 몇 초 동안 "연결을 끊었어요 [되돌리기]"를 보여 준다.
- PR이 머지되거나 닫히면 지켜보기를 끝낸다. 그 뒤 14일 동안은 사람의 새 코멘트만 받는다. DSH의 "끝난 작업도 사람 메시지로 다시 연다"에 해당한다.
- Pickle을 보관(archive)하면 지켜보기를 끝낸다. 보관을 풀어도 자동으로 되살리지 않는다.

### 5.2 감시

- 기본은 알림 피드 하나다. `gh api -i notifications -H "If-Modified-Since: <지난 Last-Modified>"`. 새 알림이 없으면 304가 오고 rate limit을 쓰지 않는다. 간격은 응답의 `X-Poll-Interval`(지금 60초)을 따른다([REST notifications](https://docs.github.com/en/rest/activity/notifications)).
- 알림의 `subject.url`이 지켜보는 PR이면 그 PR을 다음 묶음 조회(5.7)에 바로 넣고, 새 리뷰와 코멘트는 지난 감시 시각 뒤로만 읽는다.
- CI 결과는 알림이 오지 않을 수 있다(`ci_activity`는 사용자가 실행한 워크플로만). CI가 진행 중인 PR만 1분마다 묶음으로 다시 읽는다. 진행 중인 CI가 없으면 5분 주기의 전체 묶음에만 든다.
- 감시 계정에게 알림이 가지 않는 PR(4.5의 다른 계정 PR, 사용자가 참여하지 않은 PR)도 5분 주기의 전체 묶음으로 읽는다. 묶음 조회 비용이 PR 수에 거의 비례하지 않아 개수 제한을 따로 두지 않는다.
- Mac이 잠들거나 Picky가 꺼져 있으면 감시도 멈춘다. 다시 시작하면 지난 위치부터 밀린 것을 한 번에 읽는다.
- 감시는 Host의 저장소 worker thread(`agentd/src/host/repository/repository-worker.ts`)에서 돈다. 앱은 지금처럼 git이나 `gh`를 실행하지 않는다(`scripts/check-architecture-rules.js`).

### 5.3 자동관리 꺼짐과 켜짐

변화를 감지하고 칩과 팝오버에 표시하는 데까지는 Picky가 한다. 모델을 쓰지 않는다. 자동관리가 켜진 PR만 그 변화를 Pickle에게 넘기고, 그때부터 모델 턴이 생긴다.

| 설정 | 리뷰가 달리거나 CI가 실패하면 | Pickle(모델) |
| --- | --- | --- |
| 자동관리 꺼짐 (기본) | 칩에 파란 점, 팝오버 맨 위에 무엇이 왔는지와 [나중에] [Pickle에게 맡기기] | 사용자가 맡기기를 누를 때만 깨어난다 |
| 자동관리 켬 + 물어보고 대응 | 같은 표시에 "Pickle이 확인하고 있어요" | 바로 깨어나 리뷰나 실패 기록을 읽고, 어떻게 대응할지 사용자에게 묻는다(`ask_user_question`). 답을 받은 뒤에만 고친다 |
| 자동관리 켬 + 알아서 대응 | 같은 표시에 "Pickle이 대응하고 있어요" | 바로 깨어나 고치고, 커밋·push하고, 답글을 달고, 리뷰를 다시 요청한다 |

- **대상 이벤트.** 사람의 리뷰 제출(변경 요청, 코멘트), 사람의 일반 코멘트, CI 실패. 자동관리가 켜진 열린 PR에서는 사람과 봇의 승인(승인자 포함)과 CI 전부 통과(head 커밋마다 한 번, 모든 작업이 끝나고 모두 통과)도 넘긴다(2026-11 사용자 결정). 기준 브랜치와의 병합 충돌(`mergeStateStatus` = `DIRTY`)도 head 커밋마다 한 번 넘기고, 충돌이 없다는 읽기(`UNKNOWN`과 `DRAFT` 제외)가 오면 그 기억을 지워 같은 head가 다시 충돌해도 소식이 된다. 아직 넘기지 않은 충돌이 그 사이 풀렸으면 거둬들인다(2026-11-14 사용자 보고: 충돌이 나면 GitHub가 새 CI를 돌리지 않아 Pickle을 깨울 소식이 끊겼다). 기본 제공 "알아서 대응"과 "알아서 대응하고 병합"의 지시는 충돌을 기준 브랜치를 merge해서 풀게 한다(force push 금지는 그대로). Picky는 "병합해도 된다" 같은 판단 없이 사실만 전하고, 무엇을 할지는 대응 방식의 지시가 정한다. 자동관리가 꺼진 PR에서 승인과 통과는 지금처럼 칩과 팝오버에만 반영하고 새 활동이 아니다. 자동관리를 켜는 순간에는 그때 PR에 서 있는 것(다른 계정의 승인, 병합 충돌, head의 끝난 CI 결과)을 한 번 넘긴다(2026-11-12 사용자 결정, 11.11. 그 전에는 켜기 전에 통과한 head와 승인을 넘기지 않아서, 승인되고 CI가 통과한 PR에 "알아서 대응"을 켜도 아무 일도 일어나지 않았다). 병합·닫힘은 짧게 알리고 지켜보기를 끝낸다. CI 통과를 이미 넘겼어도 그 뒤에 온 승인은 따로 넘긴다. 봇(이름이 `[bot]`으로 끝나거나 GitHub App)의 리뷰 제출(코멘트 리뷰, 변경 요청)은 자동관리가 켜진 열린 PR에서만 넘기고, 사람의 리뷰와 같은 리뷰 개수와 작성자 목록에 넣는다(2026-12-16 사용자 결정. 계기는 PR #109: 이 저장소의 리뷰는 AI 코드 리뷰 App이 달아서, 봇 리뷰를 거르면 자동관리가 리뷰에 대응하지 못했다). 자동관리가 꺼진 PR에서 봇 리뷰는 칩과 팝오버에만 반영하고 새 활동이 아니다. 봇의 일반 코멘트(dependabot, codecov, CI 봇)는 언제나 넘기지 않는다. 감시 계정이 쓴 리뷰와 코멘트, 그리고 PR 작성자가 쓴 리뷰와 코멘트는 언제 썼든 새 활동이 아니고 넘기지도 않는다(5.4).
- **Pickle이 일하는 중일 때.** 자동관리가 꺼져 있으면 일하는 중이어도 넘기지 않는다. 켜져 있으면 지금 후속 메시지처럼 대기열에 넣는다. 잠든 child는 Host가 깨운다(`agentd/src/host/cron-session-delegates.ts`와 같은 경로).
- **넘기는 메시지.** 기존 `followUp` 경로로 "PR #812에 @reviewer의 리뷰가 왔어요"나 "PR #812의 lint CI가 실패했어요"와 링크, 개수만 넣고 본문은 넣지 않는다. Pickle이 `gh`로 직접 읽는다. 외부에서 온 글이 지시처럼 읽히지 않게 하려는 것이다(`docs/inbox-plan.md` 4.6과 같은 이유). 메시지 끝에 고른 대응 방식을 한 줄로 붙인다("대응하기 전에 사용자에게 물어보세요" 또는 "범위 안에서 고치고 push한 뒤 리뷰를 다시 요청하세요").
- **대화에는 한 줄만.** 넘기는 메시지는 모델이 읽는 영어 지시라서 글자를 바꾸지 않는다. 대신 Host가 같은 followUp의 context에 `githubActivity`(PR, 방식, 리뷰·코멘트 개수, CI 실패 여부. 본문 없음)를 실어 보내고, 데몬이 그 사용자 메시지에 기록한다. 앱은 이 값이 있으면 지시 글 대신 "PR #6296 새 활동을 Pickle에게 맡겼어요 · 리뷰 2개 · CI 실패"(자동관리는 "자동관리로 PR #6296 새 활동을 맡겼어요 ...") 한 줄을 그리고, 누르면 PR을 연다. 값이 없는 메시지(예전 Host), CLI, 폰 PWA는 지시 글을 그대로 보인다. 큐에서 기다리는 동안의 말풍선은 아직 글을 보인다(큐 항목에는 글만 있다).
- **해결 안 된 대화와 자동관리.** 넘기는 메시지에 해결 안 된 대화 수와 링크를 함께 넣는다. 알아서 대응에서 Pickle은 고친 대화에 답글을 달지만 해결 표시(resolve)는 하지 않는다. 해결은 리뷰어가 확인하고 하는 것이 일반적인 관례라서다.
- **알아서 대응의 경계.** 이 PR의 리뷰와 CI 실패에 대한 대응만 한다. 병합, PR 닫기, force push, 기준 브랜치 변경은 하지 않는다. 리뷰가 설계 결정이나 PR 범위 밖의 일을 요구하면 고치지 않고 묻는다(DSH의 "영향으로 멈춘다"). 이 규칙은 넘기는 메시지의 마지막 줄에 둔다(11.3). 상시 규칙(`agentd/src/domain/picky-runtime-contract.ts`)은 PR이 없는 턴에도 매번 붙으므로 쓰지 않는다.
- **GitHub에서 열기.** 칩의 파란 점을 끈다. 자동관리가 꺼져 있으면 사용자가 직접 본 것으로 치고 Host의 새 활동도 지운다. 자동관리가 켜져 있으면(멈춤 아님, 열린 PR) 아직 Pickle에게 넘기지 않은 몫은 남겨 두고, 2분 묶음이 끝나면 그대로 넘긴다. 모두 넘긴 뒤라면 예전처럼 지운다(2026-11-09, 묶음을 기다리던 변경 요청 리뷰가 이 링크 때문에 넘어가지 않은 사례).
- **[나중에].** 팝오버의 새 활동만 접는다. 칩의 파란 점은 팝오버를 연 순간 이미 꺼졌고, 다시 알리지 않는다. 맡기기 전에 리뷰가 더 오면 새 활동을 하나로 합쳐("리뷰 2개 · 코멘트 5개") 맡길 때 모두 넘긴다.
- **비용.** 자동관리가 켜진 PR은 리뷰나 CI 실패마다 모델 턴이 생긴다. 넘기는 횟수는 시간으로 자르지 않고, 5.4의 고리 막기가 멈춘 경우에만 꺼짐과 같은 표시로 돌아간다.
- 사용자 계정 앞으로 온 새 리뷰 요청(`review_requested`)은 이 기능 범위 밖이다. 이 Pickle의 PR이 아니기 때문이다. 3단계에서 "리뷰 요청이 왔어요. Pickle로 리뷰할까요?" 제안을 검토한다.

### 5.4 소음 줄이기

- **자기 글 거르기.** Pickle은 사용자 계정으로 코멘트를 쓰므로 작성자 계정으로는 사람과 Pickle을 가를 수 없다. 이 문제를 놓치면 Pickle이 자기 코멘트에 다시 깨어나는 고리가 생긴다. 그래서 시간 창이나 글 id 기록 없이 계정으로 자른다(2026-11-03 사용자 결정). 감시하는 `gh` 로그인이 쓴 리뷰와 코멘트는 언제든 새 활동이 아니고 넘기지도 않는다. 더해서 PR 작성자 로그인이 쓴 코멘트와 리뷰도 건너뛴다(작성자가 쓰는 리뷰는 스레드에 답하는 `COMMENTED`뿐이다). Pickle이 폴더마다 다른 계정으로 push하고, 그 계정이 PR 작성자일 때를 덮는다. 사용자가 자기 PR에 직접 쓴 글도 같은 이유로 알림이 아니다. 다른 사람이 쓴 글만 새 활동이다.
- **묶기.** 낱개 코멘트가 아니라 리뷰 제출 단위로 다룬다. 한 PR에 2분 안에 들어온 이벤트는 한 번에 넣는다.
- **고리 막기.** 시간당 횟수로 자르지 않는다. 리뷰가 몰리는 날이나 CI를 여러 번 고치는 정상 흐름이 막히기 때문이다. 대신 실제로 고리가 생기는 경우만 막는다.
  - CI 실패는 head 커밋마다 한 번만 넘긴다. 같은 커밋의 재실행이나 다른 CI 작업의 실패는 처음 넘긴 것에 합친다. 단, 그 head가 그 사이에 전부 통과했거나 Pickle이 작업이 도는 중에 깨어났으면 그 뒤의 결과는 다시 소식이다(11.11).
  - Pickle이 push한 뒤에도 같은 CI 작업이 5번 연속 실패하면 더 넘기지 않고 "CI 고치기를 5번 시도했지만 아직 실패해요"로 사용자에게 넘긴다. 그 작업이 한 번이라도 통과하면 수를 다시 센다. 멈춰 있던 활동의 "5번 시도" 표시와 그때 보류한 실패도 함께 지워지므로, 통과한 뒤의 새 실패는 처음부터 다시 넘긴다.
  - 사람의 리뷰와 코멘트는 수를 세지 않는다. 사람이 쓰는 속도가 곧 상한이고, 2분 묶기로 연달아 깨우는 일은 없다.
  - 봇 리뷰도 따로 세지 않는다. 리뷰 봇을 다시 부르는 코멘트(예: 이 저장소의 `/review`)를 Pickle이 달면 봇 리뷰가 오고, 그 리뷰가 다시 Pickle을 깨운다. 봇이 고칠 것을 계속 내면 이 고리는 아래 안전망(24시간 30번)에서 멈춘다(2026-12-16).
  - 안전망으로, 한 PR에서 24시간에 30번 넘게 넘기면 그 PR의 자동관리를 멈추고 칩과 팝오버에 "자동관리를 잠시 멈췄어요 [다시 켜기]"를 보여 준다. 정상 흐름으로는 닿지 않는 값이고, 감지되지 않은 고리를 끊으려는 것이다.

### 5.5 Pickle HUD의 PR 배지

지금 배지(`Picky/HUD/Conversation/PickyConversationContextLineView.swift`의 `pullRequestBadge`)는 GitHub 마크와 "PR 열림" 같은 상태 글자만 보여 주고, 누르면 GitHub로 바로 간다. 승인됐는지, CI가 깨졌는지는 GitHub를 열어야 안다.

**칩**

- 번호(`#812`)를 PR 상태 색(`DS.Integration.GitHub`)으로 쓴다. 상태 글자는 열림일 때 빼고, 초안·병합됨·닫힘일 때만 붙인다.
- 열림과 초안이면 번호 뒤에 리뷰 판정과 CI 표시를 붙인다. 리뷰는 승인됨(원 안 ✓)과 변경 요청(되돌림)만 그린다. 리뷰 대기는 열린 PR이 늘 거치는 상태라 아무것도 그리지 않는다(2026-11 정리 전에는 눈 아이콘이었다). CI는 통과(✓), 실패(엑스), 진행 중(점선 원) 아이콘만 쓰고 "CI" 글자는 붙이지 않는다. 승인됨이고 CI도 통과면 ✓ 하나만 남긴다. 색만으로 구분하지 않도록 아이콘 모양이 다르다. 접근성 라벨은 "리뷰 대기", "CI 실패"처럼 그리지 않은 상태까지 글로 쓴다.
- 해결 안 된 리뷰 대화가 있으면 리뷰 아이콘 뒤에 말풍선과 수를 붙인다(`3`). 0이면 붙이지 않는다. 승인됐어도 남은 대화가 있으면 보인다.
- 사용자가 아직 확인하지 않은 새 활동(5.3의 대상 이벤트: 사람의 리뷰와 코멘트, CI 실패, 자동관리 중이면 봇 리뷰와 승인 등)이 있으면 칩 오른쪽 위에 파란 점을 찍는다. 자동관리 여부와 상관없다. 통합 카드에서 지켜보기를 끄면 찍지 않는다. 팝오버를 열면 그때 있던 활동은 본 것으로 치고 점을 끈다(앱 메모리에만 두는 표시라 Host의 활동과 팝오버의 맡기기 상자는 그대로 남는다). 그 뒤 새 활동이 오면 다시 찍는다. 독의 Pickle 행에는 찍지 않는다(2026-11, 독 아이콘의 점이 읽음·주의 점과 겹쳐 혼란스럽다는 피드백).
- 병합됨·닫힘이면 리뷰와 CI를 빼고 결과만 남긴다.

**팝오버** (칩을 누르면 연다. GitHub로 바로 가지 않는다)

2026-11에 배치를 정리했다(시안: `.agents/skills/picky-swift-ui-mockup/references/github-connector/GitHubPullRequestPopoverCleanupMockup.swift`). 예전에는 아래 구역이 모두 같은 무게로 펼쳐져 있었고, 무엇을 해야 하는지(병합 상태)가 맨 아래에 있었다. 지금 순서는 이렇다.

1. 머리: 번호, 제목, `저장소 · 브랜치 → 기준 브랜치`. 상태 글자는 열림일 때 뺀다(번호 색이 말한다).
2. 상태 줄: 병합 가능 여부 한 문장과 그 상태의 버튼 하나(병합, 브랜치 최신화, 자동 병합 켜기, 자동 병합 끄기). 병합할 수 없으면 꺼진 병합 버튼을 그리지 않는다. 자동 병합 설명은 버튼 도움말로 옮겼다. 확인 상자, 실패, 진행 중 표시는 이 줄 바로 아래에 뜬다.
3. 새 활동 상자(아래 설명).
4. 체크리스트: 리뷰, 해결 안 된 대화, CI가 한 상자 안의 한 줄짜리 행이다. 행을 누르면 목록이 열린다. 누군가 고쳐야 하는 행(해결 안 된 대화, 실패한 CI)만 처음부터 열려 있다. 리뷰 행은 판정이 이미 줄에 있어서 닫혀 있고, "다시 요청"은 열면 보인다.
5. 자동관리 한 줄: 스위치와, 제목 아래의 대응 방식 메뉴(덧붙일 말이 있으면 접힌 설정 버튼이 강조색이 된다). 메뉴는 스위치가 꺼져 있어도 보이고 고를 수 있다(2026-11-18 사용자 결정: 켠 뒤에야 방식을 고를 수 있어서 첫 대응이 늘 기본 방식으로 나갔고, 켜고 끌 때 행 높이도 바뀌었다). 꺼진 채 방식을 바꾸면 방식만 저장되고 스위치는 그 방식으로 켠다. 방식의 지시 한 줄과 덧붙일 말은 설정 버튼을 눌러야 열린다. 일시정지, 지켜보기 꺼짐, 저장 실패는 접혀 있어도 보인다.
6. 끝: "GitHub에서 열기", 마지막 확인 시각, ⋯ 메뉴("PR과의 연결 끊기").

각 부분의 내용은 다음과 같다.

- 머리: 번호, 제목, 상태, `저장소 · 브랜치 → 기준 브랜치`.
- 새 활동: 무엇이 왔는지. 자동관리가 꺼져 있으면 [나중에] [Pickle에게 맡기기], 켜져 있으면 Pickle이 하고 있는 일("확인하고 있어요", "대응하고 있어요")을 보여 준다.
- 리뷰: 전체 판정(`reviewDecision`)과 리뷰어별 마지막 상태(`latestReviews`), 아직 답하지 않은 리뷰 요청(`reviewRequests`).
- 해결 안 된 대화: "해결 안 된 대화 3개 · 전체 7개". 그 아래 대화를 3개까지 `파일:줄`, 작성자, 첫 코멘트 한 줄, 답글 수로 나열하고, 누르면 GitHub의 그 대화를 연다. 더 있으면 "3개 더 보기". 코드가 바뀌어 지난 커밋 기준이 된 대화(`isOutdated`)는 "지난 코드" 표시를 붙인다.
- CI: "12개 중 1개 실패"처럼 요약하고, 실패와 진행 중인 작업만 이름으로 나열한다. 통과한 것은 "통과한 CI 10개" 한 줄로 묶는다. 실패한 작업은 눌러서 그 실행 기록을 연다. 화면 문구에는 "체크"를 쓰지 않고 "CI"로 통일한다. GitHub 화면의 "checks"는 한국어 사용자에게 익숙한 말이 아니고, 칩도 "CI"로 표시하기 때문이다.
- 병합 가능 여부: `mergeStateStatus`를 한 문장으로 옮긴다("변경 요청과 실패한 CI 때문에 아직 병합할 수 없어요", "리뷰와 CI를 기다리고 있어요", "병합할 수 있어요"). 판단할 수 없는 값(`UNKNOWN`)이면 줄을 뺀다.
- 자동관리(이 PR에만 적용): "이 PR 자동관리" 스위치와 설명 "리뷰가 달리거나 CI가 실패하면 Pickle에 알려줘요." 대응 방식(물어보고 대응 / 알아서 대응)은 처음에는 켠 뒤에 나왔고, 지금은 스위치와 무관하게 제목 아래에 있다(위 5번). 기본은 물어보고 대응이다. 통합 카드에서 지켜보기를 끄면 스위치가 잠기고 "통합 열기" 링크를 보여 준다. 병합·닫힘 뒤에는 스위치를 잠그고 사람 코멘트를 받는 기한을 적는다.
- 끝: "GitHub에서 열기", "PR과의 연결 끊기", 마지막으로 확인한 시각.

**데이터**

- 칩과 팝오버의 리뷰·CI 표시는 gh가 로그인돼 있으면 통합 카드 설정과 상관없이 보인다. 지금 배지와 같은 조건이다. 새 활동 점과 자동관리만 통합 카드의 지켜보기에 묶인다.
- 해결 안 된 대화 수는 `gh pr view --json` 필드에 없다. 수와 해결 여부는 5.7의 묶음 조회에 들어 있고, 팝오버를 열 때만 그 PR 하나의 대화 목록을 GraphQL로 더 읽는다. 읽기 창구는 한 번에 요청 하나만 보내므로(5.7), 팝오버를 열면 이 목록 질의를 먼저 보내고 칩을 새로 고치는 묶음 조회는 그 뒤에 보낸다. 목록이 GitHub 왕복 한 번 만에 온다(2026-11 전에는 묶음 조회가 끝난 뒤에 보내서 두 번을 기다렸다). 답이 오기 전에는 대화와 실패·진행 중 CI 수만큼(3개까지) 회색 자리표시 행을 그려서 상자 높이가 튀지 않게 한다. 질의: `pullRequest.reviewThreads(first: 100) { totalCount nodes { isResolved isOutdated path line comments(first: 1) { totalCount nodes { author { login } bodyText } } } }`. 100개를 넘으면 다음 쪽을 읽는다. cli/cli #14860에서 `isResolved`, `isOutdated`, `path`, 작성자가 오는 것을 확인했다(2026-11-02).
- PR을 찾는 질의(`gh pr list`, `agentd/src/domain/repository/pull-request.ts`의 `LIST_FIELDS`)는 그대로 두고, 찾은 PR의 리뷰·대화·CI는 5.7의 묶음 조회로 읽는다. PR마다 `gh pr view`를 따로 부르지 않는다.
- 갱신은 지금 배지의 캐시 규칙(5분 지나면 다시 읽음)을 따르되, 지켜보는 PR은 감시(5.2)가 받은 변화로 바로 고친다. 진행 중인 CI가 있으면 팝오버가 열려 있는 동안 30초마다 다시 읽는다.
- 결과는 저장소 질의 응답(`contracts/repository/`)에 필드를 더한다. 앱은 지금처럼 gh를 실행하지 않는다.

**디자인 점검** (`design/TOKENS.md`, `design/COMPONENTS.md` 기준, 시안에 반영)

- 변경 요청과 "병합할 수 없음"은 실패가 아니라 사용자 개입이 필요한 상태라 `warningText`, CI 진행 중은 `info`, 실패만 `destructiveText`다. Action Blue는 버튼과 링크에만 쓴다.
- 간격은 4pt 스케일(`DS.Spacing.space1`~`space3`), radius는 `compact`/`control`/`surface`, 그림자는 `elevation.transient`. 칩의 여백(5×2)과 tint 비율은 지금 production 배지 값을 그대로 쓴다.
- 문장은 `PickyHUDTypography.status`(11pt), 행 이름은 `labelMedium`, 구역 제목은 `metaSemibold`, 시각은 `meta`다. 10.5pt meta로 설명 문장을 쓰지 않는다.
- 한 상태에 주 버튼은 하나다. 새 활동이 있으면 "Pickle에게 맡기기", 병합할 수 있으면 병합, 최신화가 필요하면 최신화가 주 버튼이고, 병합할 수 없으면 주 버튼이 없다.
- 대응 방식 선택은 native 팝업 버튼(`PickyNativeMenuPicker`)이다. 팝오버는 `pickyInstantPopover`로 띄운다.

### 5.6 팝오버의 PR 동작

| 동작 | 보이는 조건 | gh 명령 | 안전장치 |
| --- | --- | --- | --- |
| 병합 | 열림이고 `mergeStateStatus`가 `CLEAN`(또는 `HAS_HOOKS`, `UNSTABLE`) | `gh pr merge <번호> --repo <저장소> --<방식> --match-head-commit <headRefOid>`. "병합 후 원격 브랜치 삭제"는 병합이 끝난 뒤 따로 `gh api -X DELETE repos/<저장소>/git/refs/heads/<브랜치>`로 지운다(11.7) | 팝오버 안에서 한 번 더 확인한다. 확인할 때 본 커밋으로 고정해, 그사이 올라온 커밋은 병합하지 않는다 |
| 자동 병합 켜기 (GitHub auto-merge) | 저장소가 auto-merge를 허용하고(`autoMergeAllowed`), 아직 켜져 있지 않고(`autoMergeRequest`가 없음), 필수 조건이 남아 병합이 막힌 상태(`mergeStateStatus` = `BLOCKED`) | `gh pr merge <번호> --auto --<방식> --match-head-commit <headRefOid>` | 병합과 같은 확인을 거친다. 켠 뒤에는 "자동 병합 켜짐 · @누가 켬"과 [끄기](`--disable-auto`) |
| 브랜치 최신화 | `mergeStateStatus`가 `BEHIND` | `gh pr update-branch <번호> --repo <저장소> [--rebase]` | 기본은 병합 커밋. 리베이스는 원격 브랜치를 다시 쓰므로 메뉴에만 두고 고를 때 한 번 더 묻는다 |
| 리뷰 다시 요청 | 리뷰어가 리뷰한 커밋이 지금 head와 다름 | `gh pr edit <번호> --repo <저장소> --add-reviewer <login>` | 리뷰어 행마다 하나. 보낸 뒤 행에 "다시 요청했어요"를 남긴다 |

- **자동 병합이 기다리는 것.** GitHub auto-merge는 브랜치 보호 규칙의 필수 리뷰와 필수 상태 검사만 기다린다. 필수로 지정되지 않은 CI는 기다리지 않아서, 그런 CI가 아직 돌고 있거나 실패해도 병합된다. 그래서 버튼 이름을 "CI가 끝나면 병합"처럼 쓰지 않고 "자동 병합 켜기"로 쓰고, 버튼 아래와 확인 상자에 "필수 리뷰와 필수 CI를 통과하면 GitHub가 병합해요. 필수가 아닌 CI는 기다리지 않아요."를 적는다. 필수 조건이 이미 모두 충족된 PR에서는 이 버튼을 보이지 않는다(`gh pr merge --auto`가 그때 무엇을 하는지는 확인하지 않았다. 9절).
- **병합 방식.** `gh repo view --json mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,viewerDefaultMergeMethod,deleteBranchOnMerge`(`autoMergeAllowed`는 gh에 없어 묶음 조회의 GraphQL로 읽는다)로 저장소가 허용하는 방식과 기본값을 읽는다. 버튼에는 기본 방식을 쓰고("스쿼시 병합"), 오른쪽 화살표 메뉴에 허용된 나머지만 둔다. "병합 후 원격 브랜치 삭제"의 기본값은 `deleteBranchOnMerge`를 따른다.
- **권한.** `viewerPermission`이 `WRITE` 미만이면 병합, 최신화, 리뷰 요청을 보이지 않는다. 판단할 수 없으면 버튼을 두고 gh의 거절을 그대로 오류로 보여 준다.
- **실행 환경.** 사용자가 누른 동작이므로 감시용 환경(3절)이 아니라, 지금의 push·pull 버튼처럼 그 Pickle 폴더의 환경으로 gh를 실행한다. 폴더별 계정을 쓰는 사용자에게는 그 폴더의 계정이 병합한다.
- **Pickle에게 남기기.** 동작이 끝나면 그 Pickle 대화에 시스템 기록을 한 줄 남긴다("사용자가 PR #809를 스쿼시 병합했어요"). 모델 턴은 시작하지 않는다. Pickle이 다음에 깨어났을 때 원격 상태가 바뀐 것을 알게 하려는 것이다. 최신화 뒤에는 로컬 브랜치가 뒤처지므로 맥락 줄의 pull 버튼(↓)이 나타난다.
- **오류.** 실패한 작업을 제목으로("병합하지 못했어요"), gh가 준 원인과 다음 행동을 아래 줄에 쓴다. head가 바뀌어 멈춘 경우는 "확인한 뒤에 새 커밋이 올라왔어요. 바뀐 내용을 보고 다시 병합하세요."다. 실패 뒤 병합 버튼은 보조로 내린다.
- **리뷰 뒤 새 커밋.** `gh pr view`의 `latestReviews`에는 리뷰가 달린 커밋이 빈 값으로 온다(gh 2.99.0에서 확인). GraphQL에서는 `latestReviews.nodes.commit.oid`가 오므로(2026-11-02 확인) 5.7의 묶음 조회에서 `headRefOid`와 비교한다. 개수는 세지 않고 "리뷰 뒤에 새 커밋이 있어요"만 쓴다.
- **에이전트 도구로 열지 않는 이유.** 병합과 최신화는 공유 저장소를 바꾸는 행동이다. 이 버튼들은 사람의 클릭으로만 실행하고, Pickle이 병합하는 일은 지금처럼 사용자가 대화에서 시킨 경우에 Pickle이 자기 gh로 한다.
- 알림은 macOS 배너가 아니라 Pickle 카드와 독에 띄운다. 배너는 독이 숨겨졌거나 최소화돼 있을 때만 쓴다(우편함 도착 알림과 같은 규칙).

### 5.7 GitHub 요청 한도

**왜 걸릴 수 있나.** 사용자 한 명의 토큰에는 REST 시간당 5,000회, GraphQL 시간당 5,000점이 있고, 이 한도는 그 사용자의 모든 PAT, OAuth 앱, gh가 함께 쓴다([REST 한도](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [GraphQL 한도](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)). Picky의 감시, HUD 배지, 모든 Pickle의 `gh`, 사용자가 터미널에서 쓰는 `gh`가 같은 통을 나눠 쓴다. 이 밖에 보조 한도가 있다: 동시 요청 100개, 분당 REST 900점·GraphQL 2,000점, 분당 80개·시간당 500개의 글 쓰기(코멘트, 리뷰 등). 넘으면 REST는 403이나 429, GraphQL은 200에 오류 본문이나 403이 온다. 한도에 걸린 채 계속 보내면 막힐 수 있다고 문서가 경고한다.

**PR마다 따로 부르면 걸린다.** Pickle 20개가 PR을 3개씩 열었다고 하자(PR 60개). PR마다 `gh pr view`, 대화 GraphQL, 리뷰 REST를 5분마다 부르면 시간당 약 2,160회이고, 진행 중 CI 확인과 지금 배지의 `gh pr list`가 더해진다. 한도의 절반 가까이를 Picky가 쓰고, 나머지를 Pickle들이 나눠 쓰다 보면 429가 난다.

**그래서 이렇게 읽는다.**

- **하나의 창구.** 감시, HUD 칩, 팝오버, PWA의 GitHub 읽기는 모두 Host의 GitHub 읽기 대기열 하나를 지난다. 같은 PR은 한 번 읽어 모든 화면이 나눠 쓴다. 한 번에 요청 하나만 보낸다.
- **알림 피드가 신호.** 60초마다(`X-Poll-Interval`) `If-Modified-Since`로 본다. 바뀐 것이 없으면 304이고 한도를 쓰지 않는다.
- **묶음 조회.** 지켜보는 PR의 상태를 GraphQL alias로 최대 30개씩 한 요청에 묶는다: `headRefOid`, `reviewDecision`, `mergeStateStatus`, `latestReviews { state author commit { oid } }`, `reviewRequests { totalCount }`, `reviewThreads(first: 50) { totalCount nodes { isResolved isOutdated } }`, 마지막 커밋의 `statusCheckRollup { state }`. cli/cli의 PR 30개로 실측한 비용은 1점이었다(2026-11-02, `rateLimit { cost }`). 대화 목록과 실패한 CI 작업 이름 같은 자세한 내용은 팝오버를 열 때 그 PR 하나만 읽는다.
- **주기.** 전체 묶음은 5분마다. 알림 피드가 바뀐 PR은 바로. CI가 진행 중인 PR만 1분마다(이것도 묶음). 팝오버가 열려 있는 PR은 30초마다. Mac이 잠들면 모두 멈춘다.
- **PR 찾기.** 지금 배지의 `gh pr list`는 브랜치에 PR이 아직 없을 때와 브랜치가 바뀌었을 때만 부른다. PR을 찾은 뒤에는 묶음 조회가 상태를 맡는다.

같은 PR 60개 기준으로 알림 피드는 대부분 304, 묶음 조회는 시간당 수십 요청에 수십 점 수준이다. 한도의 몇 %로 줄어든다.

**한도를 지켜보고 물러난다.**

- REST 응답 헤더 `x-ratelimit-remaining`, `x-ratelimit-reset`과 GraphQL `rateLimit { remaining resetAt }`을 매 응답에서 읽는다. 다른 프로그램이 쓴 양까지 포함한 값이다.
- Picky의 자동 읽기(감시, 묶음 조회)는 시간당 한도의 20%를 넘기지 않는다.
- 남은 양이 25% 아래면 CI 진행 중 확인과 전체 묶음을 5분, 15분으로 늦추고 알림 피드만 유지한다. 5% 아래면 재설정 시각까지 자동 읽기를 멈춘다. 통합 카드 상태 줄에 한 번만 "GitHub 요청 한도에 가까워서 확인을 늦추고 있어요 · 14:32에 다시 확인해요"를 쓴다. 칩과 팝오버는 마지막 값과 확인 시각을 보여 준다.
- 403·429·GraphQL 한도 오류를 받으면 `retry-after`가 있으면 그만큼, `x-ratelimit-remaining`이 0이면 재설정 시각까지, 둘 다 없으면 1분부터 두 배씩 기다린다. 기다리는 동안 다시 보내지 않는다.
- 사용자가 누른 동작(병합, 최신화, 리뷰 다시 요청)은 자동 읽기 제한과 별개로 보낸다. 쓰기 요청 사이에는 1초를 둔다.

**Picky가 막을 수 없는 것.** Pickle들이 직접 부르는 `gh`는 Picky의 대기열을 지나지 않는다. 자동관리를 켠 Pickle이 많으면 그쪽이 한도를 가장 많이 쓴다. Picky는 남은 양을 보고 자기 읽기를 줄이는 것까지 하고, 한도가 바닥나 Pickle의 `gh`가 실패하면 그 이유를 통합 카드에서 볼 수 있게 한다. 대기열 밖에서 Host가 직접 돌리는 `gh`는 한도 오류를 대기열에 알린다(`noteExternalLimit`): 팝오버 동작(병합 등)이 한도 때문에 실패하거나, 브랜치의 PR을 찾는 `gh pr list`(저장소 worker)가 그렇게 실패하면 자동 읽기가 같이 쉰다. 헤더가 없는 출력이라 `retry-after` 없이 1분에서 시작해 두 배씩 늘리는 기본 대기를 쓴다. 앱이 직접 묻는 배지의 `gh pr list`는 이 길에 연결하지 않았다. 자동관리의 24시간 30번 안전망(5.4)은 글 쓰기 보조 한도(시간당 500개)에도 닿지 않게 하는 장치다.

## 6. 저장

Host의 `picky.db`(`agentd/src/host/picky-db.ts`)에 마이그레이션을 더한다. 쓰는 쪽은 Host 하나다.

- `github_watch`: 감시 계정 로그인, 알림 피드의 `Last-Modified`, 마지막 성공 시각, 연속 실패 수.
- `github_followed_pr`: `repo`(owner/name), `number`, `sessionId`, `origin`(`auto` | `manual`), `autoManage`(Pickle HUD의 "이 PR 자동관리", 기본 false), `responseStyleId`(없으면 기본 대응 방식, 11.8. 전에는 `responseMode`였다), `note`(이 PR에만 덧붙일 말), `state`(`open` | `closed` | `merged`), `followUntil`, `lastSeenAt`(사용자가 마지막으로 확인한 활동, 칩의 파란 점 기준), `lastWakeAt`, 24시간 넘김 수, 넘긴 CI의 head 커밋, 같은 CI 작업의 연속 실패 수, 자동관리 멈춤 여부.
- 통합 카드의 전체 스위치는 앱 설정이 아니라 `github_watch`에 둔다. Host가 감시 여부를 정하고, 앱과 PWA가 같은 값을 본다.
- `github_unlinked_pr`: `sessionId`, `repo`, `number`, `unlinkedAt`. 자동 연결이 이 목록을 건너뛴다. "다시 연결"하면 지운다.
- ~~`github_own_comment`~~: 쓰지 않는다. 마이그레이션 4가 만들었고 이미 돌린 Mac이 있을 수 있어서, 4는 고치지 않고 마이그레이션 5가 이 표를 지운다(5.4).

앱과 PWA에는 지켜보는 PR 요약을 `githubFollowUpdated` 이벤트로 보낸다. desktop-only로 막지 않는다. Pickle 카드의 칩은 이 요약에서 그린다.

## 7. 시안

시안은 `.agents/skills/picky-swift-ui-mockup/references/github-connector/`의 SwiftUI 목업으로 렌더한다(`build/render-gallery/github-connector-proposal/index.html`). production의 Hub 테마, 버튼, 상태 라벨, 카드 표면을 재사용한 제안 화면이며, 앱에 적용한 것이 아니다. 장면은 다음과 같다.

0. 통합 페이지 배치(Notion·Google production 카드 옆의 GitHub 카드)
1. `gh` 없음
2. 준비 중(내려받기)
3. 준비 실패
4. 로그인 필요
5. 로그인 중(일회용 코드)
6. 권한 부족
7. 연결됨, PR 지켜보기 켬
8. 계정이 바뀜

HUD 쪽은 같은 폴더의 `GitHubPullRequestHUDMockup.swift`로 렌더한다(`build/render-gallery/github-pr-hud-proposal/index.html`). 맥락 줄은 Host 응답이 없는 오프스크린 하네스에서 production 뷰를 띄울 수 없어 production 토큰으로 다시 그렸고, 칩과 팝오버만 제안이다.

11. 요약 줄의 칩 변형(지금 production 칩과 비교, 리뷰 대기·CI 진행 중, 변경 요청·해결 안 된 대화·CI 실패·새 활동, 승인·CI 통과, 승인됐지만 해결 안 된 대화, 초안, 병합됨)
12. 병합 막힘, 해결 안 된 대화 목록, 리뷰 다시 요청
13. 다시 요청한 뒤, 리뷰와 CI 대기, 자동 병합(GitHub auto-merge) 켜기 제안
13b. 자동 병합 켜짐(누가 켰는지, 기다리는 조건, 끄기)
14. 새 리뷰, 자동관리 꺼짐(기본): 사용자가 맡길지 고른다
15. 새 리뷰, 자동관리 켬 + 물어보고 대응: Pickle이 확인한 뒤 묻는다
16. 새 리뷰, 자동관리 켬 + 알아서 대응: Pickle이 대응하는 중
17. 병합할 수 있음
18. 병합 확인
19. 브랜치 최신화가 필요할 때
20. 병합 실패
21. 통합에서 지켜보기를 끈 경우
22. 병합됨
23. 연결을 끊은 뒤(칩 없음, 맥락 상세의 "다시 연결", 되돌리기 토스트)

시안의 문구는 자리표시다. 구현 때 `design/UX_WRITING.md`와 `picky-ux-writing` 스킬로 확정하고 영어 문구를 함께 만든다.

## 8. 확인한 사실 (2026-11-02, 이 Mac)

| 확인 | 결과 |
| --- | --- |
| TTY 없이 `gh auth login --web` (임시 `GH_CONFIG_DIR`, 브라우저 막음, 승인 전 중단) | stdin을 기다리지 않고 stderr에 일회용 코드와 `https://github.com/login/device`를 쓴 뒤 대기했다 |
| `gh_2.103.3_macOS_arm64.zip` | `checksums.txt`의 SHA256과 일치. 실행 파일은 `Developer ID Application: GitHub (VEKTX9H2N7)` 서명, hardened runtime, `spctl`이 `Notarized Developer ID`로 받아들였다 |
| `gh` 로그인 토큰(`gho_`, OAuth 앱 토큰)으로 `GET /notifications` | 200, `X-Poll-Interval: 60`, `Last-Modified` 헤더가 왔다 |
| `gh auth status --json hosts` | 토큰 없이 `state`, `active`, `login`, `tokenSource`, `scopes`를 준다(gh 2.99.0) |
| GraphQL 묶음 조회(cli/cli PR 30개, alias, 리뷰·리뷰 커밋·미해결 대화·CI 요약 포함) | `rateLimit.cost` 1점. `latestReviews.nodes.commit.oid`와 `reviewThreads.nodes.isResolved`가 왔다 |
| `gh pr view --json latestReviews` | 리뷰의 `commit.oid`가 빈 문자열로 온다(gh 2.99.0) |
| 저장소의 auto-merge 허용 여부 | `gh repo view --json`에는 없고, GraphQL `repository.autoMergeAllowed`로 온다. PR의 `autoMergeRequest`는 `gh pr view --json`으로도 온다 |

## 9. 열린 질문

- **GitHub Enterprise.** 사내 GHE 사용자를 1단계에 넣을지. 넣으면 카드에서 호스트를 고르고, 감시를 호스트마다 따로 돌려야 한다.
- **`gh auth refresh`의 TTY 없는 출력.** 4.3과 같은지 확인하지 않았다. 다르면 의사 터미널로 실행한다.
- **HTTPS git 자격 증명.** `gh auth login --git-protocol https`가 비대화형 실행에서도 `gh auth setup-git`까지 하는지 확인하지 않았다. 하지 않으면 로그인 뒤 그 명령을 한 번 더 돌릴지, 사용자에게 물을지 정한다. 사용자의 전역 git 설정을 바꾸기 때문이다.
- **14일 연장.** 머지·닫힘 뒤 사람 코멘트를 받는 기간. DSH의 2주를 그대로 가져왔다.
- **여러 계정.** 회사 계정과 개인 계정을 함께 감시하고 싶은 사용자가 실제로 있는지 본 뒤 정한다. 1단계는 활성 계정 하나다.
- **Pickle이 대화를 해결 표시할지.** 기본은 답글만이다. 저장소마다 작성자가 해결하는 관례도 있어서, 자동관리 대응 방식에 옵션으로 둘지 정한다.
- **`gh pr merge --auto`가 이미 병합할 수 있는 PR에서 하는 일.** 바로 병합하는지 오류인지 확인하지 않았다. 버튼은 `BLOCKED`일 때만 보이지만, 그사이 조건이 충족되는 경우를 위해 확인해야 한다.
- **20%라는 몫.** Picky 자동 읽기가 시간당 한도의 몇 %까지 쓸지. 묶음 조회 덕분에 정상 흐름에서는 닿지 않는 값이라 첫 기본값으로 둔다.
- **PR 동작을 폰에서도 열지.** 병합은 되돌리기 어려운 행동이라 PWA에서는 읽기만 둘지, 같은 확인을 거쳐 허용할지 정한다.
- **비개발자 안내.** Hub 가이드(`runbook/hub-guides.md`)에 "GitHub 계정 만들기부터 연결까지"를 넣을지, 카드의 도움말로 충분한지.

## 10. 범위와 단계

| 단계 | 내용 |
| --- | --- |
| 1 | GitHub 카드(4절 상태 전부), `gh` 내려받기와 확인, 카드 안 로그인, 권한 추가, 대화의 연결 입구, 자동·직접 지켜보기, 알림 피드 감시, 알리기만 하는 이벤트 처리, 자기 글 거르기(계정 기준), HUD PR 칩과 팝오버(리뷰·CI·병합 가능 여부, 새 활동 점과 [Pickle에게 맡기기]) |
| 2 | 팝오버의 PR 동작(병합, 자동 병합, 브랜치 최신화, 리뷰 다시 요청), "이 PR 자동관리"와 대응 방식(물어보고 대응, 알아서 대응), PWA에 칩과 팝오버 |
| 3 | 새 리뷰 요청 제안, GHE, 여러 계정 |

1단계에서 하지 않는 것: GitHub용 에이전트 도구 세트(Pickle은 `gh`를 그대로 쓴다), Picky 자체 OAuth, 이슈 지켜보기, 리뷰 요청 자동 처리.

## 11. 구현 기록

기획의 1단계와 2단계(시안에 나온 병합·자동 병합·브랜치 최신화·리뷰 다시 요청, PR별 자동관리)를 단계별로 구현한다. 단계 A는 agentd의 커넥터와 읽기 창구다. 앱, 감시 루프, 칩과 팝오버는 뒤 단계다.

### 11.1 단계 A: 커넥터 (agentd)

코드는 `agentd/src/host/github/`에 있다. 순수 정책(`gh-auth-policy.ts`, `rate-limit-policy.ts`, `connector-state.ts`, `gh-pins.ts`)과 부수효과(`gh-installer.ts`, `gh-login.ts`, `gh-process.ts`, `read-queue.ts`)를 나눴고, 부수효과는 모두 주입한 가짜로 테스트한다.

- **`gh` 찾기.** 실행 중인 Host의 `PATH`(앱이 데몬에 만들어 준 값이라 사용자 셸과 Homebrew 폴더를 이미 담는다), `extraToolDirectories()`, Picky 사본(`<app support>/Tools/gh/<버전>/bin/gh`, 가장 새 버전) 순이다. 출처는 `homebrew`, `path`, `picky`로 보고한다. 저장소 질의의 `ProcessRunner`(`host/repository/process-runner.ts`)도 같은 탐색을 쓴다.
- **내려받기.** 고정 버전 2.103.3, 두 아키텍처의 zip SHA256과 `VEKTX9H2N7`은 `gh-pins.ts`에 있다. SHA256, `codesign --verify --strict`, Team ID를 모두 통과한 뒤에만 자리에 둔다. 확인과 풀기는 같은 폴더의 임시 폴더에서 하므로 실패하거나 취소해도 반쯤 설치된 `gh`가 남지 않는다. 받은 사본이 고정 버전보다 오래됐으면 `githubStatus { refresh: true }`가 조용히 새 버전으로 바꾼다(실패해도 카드에 알리지 않고, 한 시간 안에 다시 시도하지 않는다).
- **런타임 `PATH`.** 메인, Pickle, Task worker의 `PATH` 끝에 `<app support>/Tools/gh-bin`을 붙인다(`exposePickyGh`, `agentd/src/main.ts`). 이 폴더의 링크가 가장 새 사본을 가리키므로 실행 중인 Pickle도 새로 받은 `gh`를 찾는다. 끝에 붙이므로 사용자가 설치한 `gh`가 먼저고, 사용자 셸은 건드리지 않는다.
- **로그인.** `GH_BROWSER=true`, `GH_PROMPT_DISABLED=1`, TTY 없이 실행하고 stderr의 일회용 코드와 URL을 읽는다. URL은 `github.com`만 받는다. 5분 뒤 또는 취소 시 프로세스 그룹을 끝낸다. 권한 추가(`gh auth refresh --hostname github.com --scopes repo`)는 같은 코드로 돌고, TTY 없는 실제 출력은 아직 확인하지 않았다(9절).
- **저장.** `picky.db` 마이그레이션 3의 `github_watch`(한 행: 계정, `last_modified`, `enabled` 기본 켜짐, 요청 한도 상태, 마지막 성공 시각, 연속 실패 수). 지켜보는 PR 표는 단계 B가 더한다.
- **읽기 창구.** `GithubReadQueue`는 `gh api -i`(REST)와 GraphQL을 한 번에 하나씩 보낸다. 같은 `key`는 한 번만 읽는다. `x-ratelimit-*`와 GraphQL `rateLimit`를 읽어 25% 미만이면 느리게(`slow`), 5% 미만이면 자동 읽기를 멈추고(`stopped`), 403·429·GraphQL 한도 오류에는 `retry-after`, 재설정 시각, 1분부터 두 배 순으로 기다린다. 자동 읽기는 풀별로 시간당 한도의 20%까지다. 사용자가 일으킨 읽기(`priority: "user"`)는 이 몫을 건너뛰고 앞줄에 서지만, GitHub가 기다리라고 한 시간은 넘지 않는다. 쓰기는 `queue.write()`로 1초 간격을 둔다. `cadenceFor(mode)`가 감시 주기(전체 묶음 5분 또는 15분, CI 진행 중 1분 또는 5분, 팝오버 30초)를 준다.

### 11.2 Host 프로토콜: 커넥터

정의는 `agentd/src/host/github/protocol.ts`, 고정 파일은 `contracts/github-protocol/`다. 이벤트는 `github` capability를 등록한 모든 클라이언트에 가고(데스크톱 전용 아님), 명령은 우편함처럼 어떤 클라이언트든 보낼 수 있다. Host가 직접 답하며 데몬에는 닿지 않는다.

| 명령 | 필드 | 하는 일 |
| --- | --- | --- |
| `githubStatus` | `refresh?: boolean` | 상태를 `commandId`와 함께 묻는 쪽에 돌려준다. `refresh`는 `gh`와 로그인을 다시 보고, Picky 사본이 오래됐으면 바꾼다 |
| `githubInstall` | | 고정 버전을 받는다. `gh`가 없거나 Picky 사본일 때만 |
| `githubCancelInstall` | | |
| `githubLogin` | | 기기 로그인을 시작한다 |
| `githubCancelLogin` | | |
| `githubAddScopes` | | `repo` 권한을 더한다. 로그인된 계정이 있어야 한다 |
| `githubSetWatching` | `enabled: boolean` | 통합 카드의 "PR 지켜보기" 전체 스위치 |

이벤트 `githubConnectorUpdated`: `revision`, `state`(`checking`, `notInstalled`, `installing`, `installFailed`, `signedOut`, `signingIn`, `missingScopes`, `connected`, `statusFailed`), `login?`, `scopes?`, `tool?{source, version?}`, `install?{phase, receivedBytes, totalBytes?}`, `loginSession?{purpose, code?, url?, expiresAt}`, `failure?{kind, code, message}`, `throttledUntil?`, `throttleMode?`(`slow`, `stopped`), `accountChanged?{from, to}`, `watching`, `commandId?`. 오류 코드는 `githubBusy`, `githubToolMissing`, `githubInvalid`, `githubNotSignedIn`, `githubUnavailable`이다.

### 11.3 단계 B: 지켜보기 (agentd)

코드는 `agentd/src/host/github/`에 더했다. 순수 정책은 `pr-status-query.ts`(GraphQL 만들기와 읽기), `pr-activity-policy.ts`(무엇이 새 활동인가, 언제 넘기는가, 고리 막기), `pr-handoff-message.ts`, `pr-actions.ts`, `pr-summary.ts`다. 저장은 `follow-store.ts`(마이그레이션 4: `github_followed_pr`, `github_unlinked_pr`. 같은 마이그레이션이 만든 `github_own_comment`는 5가 지운다), 순서 잡기는 `follow-service.ts`(`GithubFollowService`, 읽기 대기열과 저장소 소유자는 하나)다. 바깥 효과(대기열, 저장된 세션, 저장소 worker, 데몬, Pickle 폴더의 `gh`)는 모두 `FollowDeps`로 들어오므로 가짜로 테스트한다.

**결정: 자동관리 규칙은 넘기는 메시지에 둔다.** 5.3은 "알아서 대응의 경계"를 상시 규칙에 두라고 했다. 상시 규칙은 PR이 없는 턴과 메인 에이전트에도 매번 붙어 토큰을 쓰고, 이 규칙은 PR의 활동을 넘길 때만 필요하다. 그래서 메시지 마지막 줄이 방식별 규칙을 말한다. 물어보고 대응은 `ask_user_question`으로 묻기 전에 코드를 바꾸지 않게 하고, 알아서 대응은 이 PR의 리뷰·CI 범위 안에서 고치고 push하고 답글을 달되 대화를 해결 표시하지 않고 변경을 요청했거나 코멘트를 남긴 리뷰어에게만 리뷰를 다시 요청하게 하며(승인한 리뷰어에게는 다시 요청하지 않는다) 병합, PR 닫기, force push, 기준 브랜치 변경을 금지하고 설계 결정이나 PR 밖의 일이면 묻게 한다. 사용자가 "Pickle에게 맡기기"를 누르면 "맡겼으니 gh로 읽고 이 PR 안에서 대응하라"가 붙는다. 병합, PR 닫기, force push, 기준 브랜치 변경, 대화 해결 표시 금지와 "설계 결정이나 PR 밖의 일이면 묻는다"는 경계는 한 문장(`HAND_OFF_BOUNDARY`)으로 모아 세 방식의 메시지 끝에 모두 붙는다(11.6). 메시지에는 PR 링크, 온 것의 개수와 사람, 실패한 CI 작업 이름, 해결 안 된 대화 수만 있고 리뷰나 코멘트의 본문은 없다.

**동작 요약**

- **연결.** 앱이 보여 주는 세션을 `githubTrackSessions`로 알리면 Host가 세션 폴더의 브랜치를 보고(`probe`), PR이 없거나 브랜치가 바뀌었을 때만 저장소 질의(`summary`, `pullRequest`)로 그 브랜치의 PR을 찾는다. 브랜치에 PR이 없으면 5분 동안 다시 묻지 않는다. 다만 Pickle이 PR을 연 흔적이 보이면 그 세션의 브랜치를 다음 회차를 기다리지 않고 바로 다시 본다. 흔적은 Host가 클라이언트에 전달하는 프로젝션 트랜잭션에서 찾는다(`pr-creation-hints.ts`): 끝난 도구가 `gh pr create`를 실행했거나, 도구 결과나 아티팩트에 PR 링크가 있는 경우다. 흔적은 세션마다 한 번만 반영하고, 어떤 PR을 붙일지는 여전히 브랜치 조회가 정한다. 그래서 남의 PR 링크는 아무것도 붙이지 않는다. 열린 PR만 자동으로 연결하고, 끊은 PR과 다른 Pickle이 지켜보는 PR은 건너뛴다. 브랜치가 바뀌면 옛 브랜치의 열린 자동 연결은 풀리고, 병합·닫힘 PR은 14일 동안 남는다. 보관하거나 삭제한 Pickle의 PR은 지켜보기를 끝내고, 보관은 "끊은 PR"로 기억해 보관을 풀어도 되살아나지 않는다.
- **읽기.** 알림 피드(`If-Modified-Since`, `X-Poll-Interval`)가 바뀐 PR을 바로 읽게 하고, 묶음 GraphQL(30개씩)이 상태를 읽는다. 주기는 `cadenceFor`를 따른다(전체 5분, CI 진행 중 1분, 팝오버가 열린 PR 30초). 한도가 `stopped`면 자동 읽기를 멈추고 풀리는 때까지 기다린다. 팝오버 상세(대화 3개까지와 전체 수, 실패·진행 중 CI 작업과 주소)는 열 때 그 PR 하나만 읽는다.
- **새 활동.** 연결한 시각 뒤에 사람이 쓴 리뷰(승인 제외)와 코멘트, 그리고 모든 작업이 끝난 head의 CI 실패다. 봇의 리뷰(승인, 코멘트 리뷰, 변경 요청)는 자동관리가 켜진 열린 PR에서만 새 활동으로 넘기고, 봇의 일반 코멘트는 넘기지 않는다(5.3, 2026-12-16). 감시 계정이 쓴 리뷰와 코멘트, 그리고 PR 작성자(`author { login }`)가 쓴 코멘트와 리뷰는 시각과 상관없이 건너뛴다. 시간 창과 id 기록은 쓰지 않는다. 통합 카드의 스위치가 꺼지면 새 활동과 넘기기는 멈추고 칩의 리뷰·CI 데이터만 읽는다. 스위치를 켜도 꺼져 있던 동안의 글은 새 활동이 아니다.
- **넘기기.** 자동관리가 켜진 열린 PR의 활동은 첫 이벤트에서 2분 뒤 한 번에 넘긴다(기존 `followUp`을 Host가 그 Pickle의 데몬에 보내고, 잠든 child는 `wakeForHost`로 깨운다). 실패하면 1분 뒤 다시 시도한다. 고리 막기는 head당 CI 실패 1회, 같은 CI 작업 5번 연속 실패 시 넘기기 중단(`activity.ciAttempts`로 앱에 알림), 24시간 30회 초과 시 자동관리 일시 중지(`autoManagePaused`)다. Pickle이 1분 넘게 쉬면 "대응하고 있어요" 표시(`handling`)가 끝난다.
- **동작.** 병합, 자동 병합 켜기·끄기, 브랜치 최신화(병합 또는 리베이스), 리뷰어 다시 요청은 `queue.write()`를 거쳐 Pickle 폴더에서 그 폴더의 환경으로 `gh`를 실행한다. 저장소가 허용하지 않는 방식, 쓰기 권한 없음, 닫힌 PR, 형식이 틀린 인자는 `gh`를 시작하지 않고 `githubActionResult { ok: false }`로 이유를 돌려준다. 성공하면 Pickle 대화에 시스템 줄을 남기고(턴 없음) 그 PR을 다시 읽는다.
- **Pickle 도구.** `pr_follow`(`pr` 인자는 URL, `owner/name#N`, `#N`; 다른 Pickle이 지켜보면 `githubFollowedElsewhere`로 사용자에게 묻게 하고 `move: true`로 옮긴다)와 `pr_unfollow`는 Pickle 런타임에만 있다. 우편함과 같은 길(`githubRequests` 능력, `githubRequested` 이벤트, `completeGithubRequest` 명령)로 Host에 닿는다. 자동관리 켜기·끄기는 도구가 아니라 `picky pr-auto-manage --self`이고, `pr_follow` 설명이 사용자가 시킬 때만 쓰라고 가리킨다(5.1).

**Host 프로토콜 추가.** 이벤트는 `github` 능력을 등록한 모든 클라이언트에 간다. 모양은 `agentd/src/host/github/protocol.ts`와 `contracts/github-protocol/`가 정본이다.

| 명령 | 필드 | 답 |
| --- | --- | --- |
| `githubTrackSessions` | `sessionIds[]` (이 연결의 앞선 목록을 바꾼다) | ack |
| `githubFollowedPullRequests` | `sessionId` (`github`를 등록하지 않는 CLI용) | `githubFollowedPullRequests`를 묻는 쪽에 보내고 ack |
| `githubSetAutoManage` | `sessionId, repo, number, on?, styleId?, note?` (`mode?`는 옛 클라이언트용. `on`을 빼면 스위치와 멈춤을 그대로 둔다) | ack |
| `githubUnlink`, `githubRelink` | `sessionId, repo, number` | ack (그 뒤 `githubPullRequestsUpdated`) |
| `githubHandOff` | `sessionId, repo, number` | ack, 못 닿으면 `githubUnavailable` 오류 |
| `githubDismissActivity` | `sessionId, repo, number` (GitHub에서 연 사용자) | ack |
| `githubPullRequestDetail` | `sessionId, repo, number, open` | `open`이면 `githubPullRequestDetail`을 묻는 쪽에 보내고 ack |
| `githubAction` | `sessionId, repo, number, kind` (`merge`, `enableAutoMerge`, `disableAutoMerge`, `updateBranch`, `addReviewer`) + `method?, headSha?, deleteBranch?, rebase?, login?` | `githubActionResult`, ack |

| 이벤트 | 내용 |
| --- | --- |
| `githubPullRequestsUpdated` | `revision, full, watching, sessions[]`. 항목은 `sessionId`, `pullRequests[]`(요약), `unlinked[]`(`repo, number, url, title?`). `full`이면 앞선 것을 모두 바꾸고(등록 직후 한 번), 아니면 항목마다 그 세션의 것을 바꾼다. 빈 `pullRequests`와 `unlinked`는 "지워라"다 |
| `githubPullRequestDetail` | `commandId, sessionId, repo, number, threads[≤3], unresolvedTotal, threadsTotal, moreThreads, ciJobs[](failing\|running, url?), passedCount, checkedAt` |
| `githubActionResult` | `commandId, sessionId, repo, number, kind, ok, message?` (`message`는 `gh`의 사유) |
| `githubFollowedPullRequests` | `commandId, sessionId, watching, pullRequests[]`(`repo, number, url, title?, state, autoManage, autoManagePaused, responseStyleId, responseStyleName, note?`). GitHub를 읽지 않고 Host의 기록으로 답한다 |

요약(`GithubPullRequestSummary`)은 `repo, number, title, url, state, isDraft, headRef, baseRef, headSha, reviewDecision, reviewers[](login, verdict, reviewedBeforeHead), requestedReviewers[], threads{unresolved,total}, ci{state,total,passed,failing,running}, mergeStateStatus, autoMerge{enabledBy}|null, repository{mergeMethods[], defaultMergeMethod, deleteBranchOnMerge, autoMergeAllowed}, viewerCanWrite, origin, autoManage, responseMode, autoManagePaused, followUntil?, activity{kind, actor?, counts{reviews,comments,ciFailures}, failingJob?, ciAttempts?, at, handling}|null, checkedAt`다. 앱이 요약을 받는 법: `registerAppCapabilities`에 `github`를 넣어 `githubPullRequestsUpdated`(전체)를 받고, 보이는 세션을 `githubTrackSessions`로 알린다.

데몬과 Host 사이에는 `githubRequests` 능력, `githubRequested`/`completeGithubRequest`, Host가 보내는 `recordSystemNote { sessionId, text, presentation? }`(소유 데몬이 대화에 시스템 줄을 남기고 턴은 시작하지 않는다. `text`는 Pickle·CLI·웹·옛 앱이 읽는 영어 줄이고, `presentation`은 앱이 자기 언어로 그리는 `githubPullRequest*` 코드와 값이다)를 더했다. 앱은 이 셋을 쓰지 않는다.

**알려진 한계.** 자기 글 걸러내기는 계정으로만 한다(5.4). Pickle이 감시 계정도 PR 작성자도 아닌 계정으로 쓴 글은 사람의 글과 가를 수 없다. 이 계정이 볼 수 없게 된 PR은 마지막 값을 유지하고 "볼 수 없어요"로 표시하며 계정이 바뀔 때까지 읽지 않는다(11.6). 대화 목록은 100개까지 읽고 다음 쪽은 읽지 않는다. 시스템 줄과 넘기는 메시지는 영어 문장이다.

### 11.4 단계 D: HUD 칩과 팝오버 (Swift)

단계 C는 통합 카드(`Picky/Hub/Plugins/PickyHubGithubCard*.swift`, `PickyGithubConnectorStore`)였다. 단계 D는 Host의 지켜보기(11.3)를 앱의 칩, 팝오버, 독, 카드 목록으로 옮긴다. 앱은 여전히 `gh`와 git을 실행하지 않는다.

- **프로토콜.** `Picky/Protocol/PickyGithubPullRequestProtocol.swift`가 11.3의 이벤트 셋(`githubPullRequestsUpdated`, `githubPullRequestDetail`, `githubActionResult`)과 여덟 명령의 빌더를 가진다. `contracts/github-protocol/`의 모든 고정 파일을 `PickyGithubPullRequestProtocolContractTests`가 읽고, 앱이 만드는 명령이 고정 파일과 같은 바이트인지 비교한다. 알 수 없는 열거 값(새 `mergeStateStatus` 등)은 그림 전체를 깨지 않고 `unknown`과 `undecided` 같은 안전한 값으로 읽는다. 명령 봉투의 `kind`와 `mode`는 `clearQueue`, `setGlobalModelScope`와 같은 칸을 쓰므로 `PickyCommandKind`, `PickyCommandMode`가 두 어휘를 함께 담는다(전송 철자는 그대로다). 팝오버 명령의 id는 `github-pr-cmd-` 머리말을 써서 카드의 오류와 섞이지 않는다.
- **저장소.** `PickyGithubPullRequestStore`는 Pickle마다 관찰 가능한 모델 하나(`PickyGithubSessionModel`)를 둔다. 칩, 독 행, 팝오버는 자기 Pickle의 모델만 읽으므로 다른 Pickle의 리뷰가 맥락 줄을 다시 그리지 않는다(`docs/perf-profiling.md`의 맥락 줄 계약). 앱은 독이 보여 주는 Pickle의 id를 300ms 묶어 `githubTrackSessions`로 보내고, 재연결하면 다시 보낸다. 팝오버를 열고 닫을 때 `githubPullRequestDetail { open }`을 보낸다. 동작 버튼은 응답(`githubActionResult`)이 올 때까지 "하고 있어요" 상태이고, 같은 버튼을 두 번 눌러도 한 번만 나간다.
- **칩.** `pullRequestBadge`를 대신한다(`PickyGithubPullRequestChipView`). 번호는 PR 상태 색, 열림·초안이면 리뷰 아이콘, 해결 안 된 대화 수, CI 표시가 붙는다. 모양과 여백은 이전 배지와 같다. 새 활동 점은 카드의 "PR 지켜보기"가 켜져 있고 활동이 있을 때만 찍힌다. 요약이 없으면 지금의 Host 브랜치 조회가 번호와 상태만 있는 칩(누르면 GitHub)으로 남는다. 사용자가 연결을 끊은 PR은 이 조회가 다시 가져와도 칩이 되지 않는다.
- **팝오버.** `PickyGithubPopoverPresentation`(순수)이 어떤 상자, 어떤 버튼, 어떤 문장인지 정하고 `PickyGithubPopoverContent`가 그린다. `pickyInstantPopover`로 열린다. 결정은 다음과 같다.
  - 병합 방식은 저장소의 기본값을 따르되 허용되지 않았으면 허용된 첫 방식이다. "병합 후 원격 브랜치 삭제"의 기본값은 `deleteBranchOnMerge`다. 확인 상자는 보던 커밋(7자리)을 말하고, 그 커밋이 `headSha`로 간다.
  - 자동 병합 켜기는 같은 확인 상자를 거치고, 방식은 기본 방식이다(삭제 옵션은 명령에 없어 두지 않았다). 끄기는 확인 없이 바로 보낸다. 브랜치 최신화는 병합 커밋 방식이 바로 나가고, 리베이스만 메뉴에서 고르면 확인을 묻는다.
  - 병합이 실패하면 gh의 문장을 그대로 보여 준다. "head 커밋이 바뀌었다"는 문장만 계획서의 문구로 바꾼다. 병합 버튼은 보조로 내려간다.
  - 쓰기 권한이 없으면 병합, 자동 병합, 최신화, 다시 요청을 숨긴다. `UNKNOWN`이면 병합 문장과 버튼을 뺀다. `DIRTY`와 `DRAFT`는 비활성 병합 버튼만 둔다.
  - "나중에"는 팝오버의 상자를 한 줄("새 활동 · @누구 · 리뷰 2개")로 접고, 그 줄에 "Pickle에게 맡기기"를 남긴다(11.6). 앱을 다시 시작하면 다시 펼쳐진다(저장하지 않는다). CI 5번 실패로 Host가 멈춘 경우와 자동관리가 멈춘 경우는 자동관리가 켜져 있어도 "Pickle에게 맡기기"를 보여 준다. 자동관리가 켜져 있고 Pickle이 아직 받지 않은 열린 PR은 "Pickle에게 곧 알려요."를 쓴다. 병합되거나 닫힌 PR의 활동은 Host가 넘기지 않으므로 이 문구를 쓰지 않고 "나중에" / "Pickle에게 맡기기"를 보여 준다(11.6).
  - 자동관리 스위치는 통합 카드의 스위치가 꺼졌을 때(통합 열기 링크, `picky://hub/integrations`)와 병합·닫힘 뒤에 잠긴다.
- **연결 끊기.** Host에 바로 보내고, 보관 되돌리기와 같은 토스트(`PickyHUDArchiveUndoToast`의 새 종류)가 6초 동안 "되돌리기"를 준다. 맥락 상세의 링크 목록에는 끊은 PR이 "다시 연결"과 함께 남는다. 토스트는 포인터가 있는 화면에 뜬다.
- **독.** 독 행에는 PR 점을 찍지 않는다(2026-11에 뺐다). 새 활동은 맥락 줄의 칩과 통합 카드 목록에만 보인다.
- **통합 카드.** 지켜보는 PR 목록(Pickle 이름, 상태 한 줄, 행을 누르면 그 Pickle)을 채웠다. 스위치가 꺼져 있으면 목록을 숨긴다. 이 Mac에 없는 Pickle의 PR은 올리지 않는다. 2026-11-14에 이 목록을 카드에서 뺐다. PR 상태는 각 Pickle 카드의 배지와 팝오버에서만 본다. 이 문서에서 카드의 목록이나 "Hub 행"을 말하는 문장은 그 전의 설명이다.
- **메인 에이전트.** 사용자 안내서 도구(`read_picky_user_guide`)의 딥링크 규칙에 "GitHub(또는 Notion, Google Workspace)를 연결해 달라고 하면 `picky://hub/integrations`를 가리키고 로그인을 직접 진행하지 않는다"를 더하고, 그 경로의 설명(`PICKY_DEEP_LINK_ROUTES`)에 GitHub를 적었다. 모델에는 경로만 보이므로 규칙 문장이 실제로 일한다.
- **검증.** 순수 정책(칩 기호, 활동 상자 모드, 병합 영역, 권한, 실패 문구), 저장소(그림 교체 규칙, 명령, 동작 상태), 프로토콜 고정 파일을 Swift Testing으로 확인한다. 렌더 갤러리(`PickyGithubPullRequestRenderGalleryTests`, 출력 경로를 요청 파일에 쓸 때만 파일을 만든다)가 production 맥락 줄 위의 칩 여섯 상태와 팝오버 열네 상태를 다크·라이트로 그린다.

**알려진 한계.** 4.6의 "Pickle의 gh 인증 오류 아래 연결하기 버튼"은 하지 않았다(도구 결과를 렌더하는 쪽에 판별 훅이 없다). 갤러리는 정적 그림이라 네이티브 팝오버의 위치, 메뉴 펼침, hover, 키보드 포커스는 확인하지 않았다. 팝오버 안의 병합 방식 메뉴(`Menu`)는 실제 앱에서 한 번 눌러 봐야 한다.

### 11.5 수정 라운드 (2026-11-03)

리뷰에서 나온 일곱 가지를 고쳤다.

- **CI 5번 실패 표시와 통과.** CI가 한 번 통과하면 활동의 `ciAttempts`도 지운다. 5번째로 멈춰 보류하던 실패는 함께 버려서, 통과한 뒤에 그 실패가 늦게 넘어가지 않는다. 새 실패는 `raiseCiFailure`가 `ciAttempts`를 명시적으로 넣거나 빼므로 묵은 5가 남지 않는다(5.4).
- **병합 확인의 head 고정.** 병합과 자동 병합 확인 상자는 상자를 연 순간의 `headSha`를 들고 있다. 상자에 그 커밋을 보여 주고, Host에는 정확히 그 값을 보낸다(Host가 `--match-head-commit`으로 넘긴다). 상자가 열려 있는 동안 요약의 head가 바뀌면 상자를 "새 커밋이 올라왔어요" 안내로 바꾸고, 사용자가 닫은 뒤 다시 눌러야 한다(`PickyGithubPopoverPresentation.mergeQuestion`).
- **`noteExternalLimit` 연결.** 팝오버 동작의 `gh`가 한도 오류로 실패하면(`rate limit`, `abuse detection`, `HTTP 429` 같은 출력) 대기열에 알린다. 저장소 worker의 `gh pr list`는 한도 오류로 실패하면 배지 문서에 `rateLimited: true`를 달고(배지에는 여전히 "PR 없음"), Host의 연결 조회(`findPullRequest`)가 그 표시를 읽어 대기열에 알린다. 앱이 직접 묻는 배지의 `gh pr list`는 연결하지 않았다. 헤더가 없어 기본 대기(1분, 두 배씩)를 쓴다.
- **메모리 정리.** Host는 보관·삭제된 Pickle의 `linkChecks`, `missingStrikes`, `handOffRetryAtMs`, `popovers`, `lastSent`를 지운다. `lastSent`는 빈 항목을 클라이언트에 한 번 보낸 뒤 지운다. 아무도 보지 않고 지켜보는 PR도 없는 Pickle의 브랜치 조회 기록은 5분이 지나면 지운다. 앱의 `PickyGithubPullRequestStore`는 전체 그림을 받을 때, 아무것도 따라가지 않고 도크에 보이지 않고 열린 팝오버도 진행 중인 동작도 없는 Pickle의 모델을 버린다.
- **링크 제한.** GitHub 답에서 온 주소는 https만, 계정 정보가 없는 것만 받는다. PR과 대화 주소는 `github.com`과 그 하위 도메인만이고, CI 작업 주소는 외부 CI 서비스를 위해 https면 어느 호스트든 받는다. Host는 이벤트를 만들 때 맞지 않는 주소의 필드를 버리고(PR 주소는 `https://github.com/<repo>/pull/<n>`으로 대신한다. `web-url.ts`), 앱은 `PickyGithubLinkPolicy`로 한 번 더 확인한다(`PickyGithubPullRequestStore.open`, "GitHub에서 열기", 맥락 줄의 `Link`).
- **`gh` 서명 확인.** `codesign`에 요구 조건(4.2)을 주어 Apple 사슬과 GitHub 인증서를 요구한다. SHA256 고정과 Team ID 확인은 그대로 둔다. 이 Mac에는 GitHub가 서명한 `gh`가 없어(Homebrew 사본은 서명이 없다) 실제 사본으로 통과하는 쪽은 확인하지 못했고, 요구 조건 문법과 거부하는 쪽만 `codesign`으로 확인했다.
- **자기 글 거르기.** 시간 창과 `github_own_comment` 사용을 없애고, 감시 계정과 PR 작성자 기준으로 바꿨다(5.4). 마이그레이션 4는 그대로 두고 5가 표를 지운다. PR 작성자는 GraphQL의 `author { login }`로 읽는다.

### 11.6 자체 점검 1회차

사용자 결정을 따라 아래를 바꿨다. 위 11.1~11.5의 문장은 이 절과 다르면 이 절이 맞다.

**동작**

- **병합·닫힌 PR의 활동.** Host는 병합되거나 닫힌 PR의 활동을 자동으로 넘기지 않는다. 그래서 그 활동이 아직 넘겨지지 않았으면 팝오버는 항상 수동 상자(나중에 / Pickle에게 맡기기)를 보여 주고 "곧 알려요"를 쓰지 않는다.
- **맡기기와 다시 연결의 실패.** 앱은 `githubHandOff`와 `githubRelink`의 명령 id를 `githubAction`처럼 기억하고, `error`가 오면 Host의 문장을 보인다. 맡기기는 팝오버의 상자 안(버튼 밑 실패 상자), 다시 연결은 맥락 상세의 끊은 PR 행 밑이다. `ack`가 오면 기다림을 끝낸다.
- **`gh`를 못 쓸 때(2026-11 수정).** 저장된 상태가 연결이 아니면 다시 연결과 `pr_follow`는 `gh` 로그인을 한 번 더 보고 나서야 `githubNotSignedIn`으로 거절하고, 로그인이나 내려받기가 진행 중이면 `githubBusy`로 답한다. 끊은 PR 기록은 연결이 저장된 뒤에만 지우므로 거절돼도 행이 남는다. GitHub를 읽는 동안 다른 Pickle이 그 PR을 연결했으면 소유자를 다시 보고 `githubFollowedElsewhere`로 거절한다. 감시 루프는 연결이 아닐 때도 보이는 Pickle이나 지켜보는 PR이 있으면 1분부터 두 배씩 15분까지 간격을 늘려 `gh`를 다시 본다(한 번의 실패로 카드를 열 때까지 멈추던 문제). `refresh()`는 진행 중인 확인에 합류하지 않고 그 뒤에 새로 한 번 더 본다. 로그인 직후 그 전에 시작된 확인의 "로그아웃" 결과가 남지 않게 하기 위해서다. 경우의 수는 TLA+ 모델로 확인했다.
- **"다시 요청했어요" 정리.** 새 요약이 오면, 그 사람에게 아직 리뷰가 요청돼 있고 그 사람의 리뷰가 옛 커밋에 있는 동안만 "다시 요청했어요"를 유지한다. 둘 중 하나가 아니면 Host의 상태가 말한다.
- **계정이 바뀔 때(4.5).** Host는 지켜보는 PR이 있으면 활성 `gh` 로그인을 15분마다 한 번 보고(카드를 새로고침할 때도 본다), 바뀌면 알림 피드 위치와 읽기 일정을 새로 시작한다. `githubConnectorUpdated`에 `accountChanged{from,to}`를 한 시간 동안 싣고, 카드 상태 줄이 "gh 계정이 @a에서 @b로 바뀌었어요"를 보여 준다. 처음 보는 계정은 바뀐 것이 아니다. 새 계정에게 `null`로 답이 오는 PR(없거나 볼 수 없음)은 요약에 `unreadable: true`를 달고, 마지막 값과 함께 유지하되 계정이 다시 바뀔 때까지 읽지 않는다. 읽을 수 없는 답(형식이 깨짐)은 이 경우가 아니라 다음 주기에 다시 읽는다. 팝오버는 "지금 연결된 계정으로는 이 PR을 볼 수 없어요." 한 줄과 푸터만 보이고, Hub 행은 "볼 수 없어요"를 보인다. 그 PR의 새 활동 점과 넘기기는 멈춘다.
- **요청 한도가 `stopped`일 때.** 브랜치 조회(`gh pr list`)도 하지 않는다. `githubConnectorUpdated.throttleMode`(`slow`, `stopped`)가 카드에 "확인을 늦추고 있어요"와 "자동 확인을 멈췄어요"를 가른다.
- **나중에.** 상자는 한 줄로 접히고 "Pickle에게 맡기기"가 남는다. 점은 그대로다. 같은 활동에서만 접히고 새 활동이 오면 다시 펼쳐진다.
- **넘기는 메시지.** 경계(`HAND_OFF_BOUNDARY`: 병합·PR 닫기·force push·기준 브랜치 변경 금지, 대화 해결 표시 금지, 설계 결정이나 PR 밖의 일이면 사용자에게 묻기)는 물어보고 대응, 알아서 대응, 맡기기 세 메시지에 모두 같은 문장으로 붙는다. 맡기기 상자에는 "Pickle이 리뷰를 읽고 이 PR 안에서 고쳐요. 병합·PR 닫기는 하지 않도록 지시해요."가 붙는다. 이 말은 지시이지 보장이 아니므로 문구도 "지시해요"다.
- **시스템 줄.** 병합에서 원격 브랜치 삭제를 골랐으면 "원격 브랜치도 지웠어요"를 덧붙인다.

**디자인**

- 팝오버의 머리(번호, 제목, 상태)와 맨 밑(GitHub에서 열기 등)은 고정이고, 새 활동 상자 뒤의 리뷰·대화·CI·병합·자동관리는 `ScrollView`다. 높이 한도는 팝오버가 있는 화면의 `visibleFrame` 높이에서 고정부(260pt)를 뺀 값이고(최소 200pt), 화면을 모르면 520pt다(`PickyGithubPopoverLayout`).
- 새 활동 상자가 "Pickle에게 맡기기"를 기본 버튼으로 내밀면(수동과 접힌 줄) 병합·브랜치 최신화 버튼은 보조로 내려간다. 상태마다 기본 버튼은 하나다.
- 병합·최신화 버튼(켜진 것만)과 Hub의 지켜보는 PR 행은 hover와 누름에 반응하고, 확인 상자는 기본 버튼에 `Return`, 취소에 `Esc`를 준다.
- CI 행은 상태 단어와 작업 이름을 한 줄로 읽고(누르면 열리는 행은 "GitHub에서 열기" 힌트), 병합·최신화 메뉴 버튼은 이름("병합 방식 고르기", "최신화 방식 고르기")이 있다. 제목은 두 줄까지, 리뷰어 이름은 한 줄이다.
- 병합 영역의 버튼, 새 활동 상자의 버튼, 푸터는 한 줄에 안 들어가면 세로로 쌓는다(`ViewThatFits`). 글꼴 130%와 영어에서 확인했다.

**문구**

- "CI 고치기를 N번 시도했지만"은 Host가 Pickle의 시도를 알지 못하므로 "같은 CI가 N번 연속 실패했어요"로 바꿨다.
- 권한 추가 문구는 이 권한이 비공개 저장소의 PR 읽기와 팝오버의 병합·브랜치 최신화에 쓰인다고 말한다.
- 알아서 대응의 설명은 "병합·PR 닫기는 하지 않도록 지시해요", 일시 중지 뒤 버튼은 "다시 시작", 더 보기는 "GitHub에서 N개 더 보기 ↗", 답글은 "답글 N개"다.
- 자동 병합 확인 상자는 "새 커밋이 올라오면 멈춰요"를 빼고 "켤 때의 커밋은 …예요"로 말한다. 자동 병합이 새 커밋에서 멈춘다고 단정할 근거를 확인하지 못했기 때문이다. 확인 상자는 켤 때 본 커밋만 말한다.
- Hub 카드: "GitHub 준비하기를 누르면"처럼 버튼 이름을 그대로 쓴다. `hub.connectors.more.detail`은 카드가 없는 서비스(Linear, Sentry)를 예로 든다. 카드 목록의 리뷰·코멘트 개수는 HUD의 같은 키를 쓴다.

**하지 않은 것.** 계정 바뀜 안내는 한 시간 뒤에 지우는 방식이고, 사용자가 닫는 버튼은 없다. 다시 연결 실패는 맥락 상세의 행에만 보이고 토스트에는 뜨지 않는다(토스트는 눌리면 이미 사라져 있다). 팝오버의 실제 스크롤, 키보드 단축키, hover, 메뉴 펼침은 갤러리(정적)로는 확인하지 않았다.

### 11.7 자체 점검 2회차

사용자 결정을 따라 아래를 바꿨다. 11.1~11.6과 다르면 이 절이 맞다.

**동작**

- **볼 수 없는 PR의 판정.** 묶음 조회에서 별칭이 `null`이어도, 같은 답에 `NOT_FOUND` 말고 다른 오류(`INTERNAL`, `SERVICE_UNAVAILABLE`, `FORBIDDEN`(SAML), 시간 초과)가 있으면 "볼 수 없음"으로 보지 않는다. 그 PR은 읽을 수 있는 채로 두고 다음 주기에 다시 읽는다. 오류가 없거나 모두 `NOT_FOUND`일 때만 `unreadable`이다(`parseStatusBatch`).
- **Host를 다시 시작한 뒤의 볼 수 없는 PR.** 마지막으로 읽은 제목과 주소를 `github_followed_pr`에 둔다(마이그레이션 6의 `last_title`, `last_url`. 상태는 원래 있었다). 다시 시작한 뒤 읽은 값이 아직 없는 채로 볼 수 없다는 답이 오면, 이 기록으로 최소한의 요약(`unreadable: true`, 나머지는 빈 값)을 만들어 Hub 행과 팝오버가 "볼 수 없어요"를 보인다. 전에는 요약이 없어 행이 사라졌다.
- **병합 후 원격 브랜치 삭제.** `gh pr merge --delete-branch`는 로컬 브랜치도 지우고 Pickle의 체크아웃을 옮기므로 쓰지 않는다. 병합이 성공한 뒤에만 원격 head 브랜치 하나를 `gh api -X DELETE repos/<저장소>/git/refs/heads/<브랜치>`로 지운다. head가 같은 저장소에 있을 때만(`isCrossRepository`가 거짓일 때, 모르면 포크로 본다), 브랜치 이름이 평범할 때만(글자·숫자와 `. _ - /`, 빈·숨김·`..` 구간 없음, `.lock` 끝 아님) 지우고, head가 base 브랜치이면 지우지 않는다. 이미 없다는 답(저장소 설정이 지웠을 때의 422, 404)은 지운 것으로 센다. 시스템 줄은 "원격 브랜치를 지웠고 이 폴더의 로컬 브랜치는 그대로 뒀다"를 말한다. 지우지 못하거나 건너뛰면 병합은 실패가 아니다: `githubActionResult`가 `ok: true`에 이유를 `message`로 싣고, 팝오버는 머리 아래에 "병합했어요. 원격 브랜치는 그대로 뒀어요"와 그 이유를 보인다(팝오버를 다시 열면 사라진다). 이유 문장은 Host가 영어로 준다.
- **다시 연결 되돌리기가 거절될 때.** 토스트의 "되돌리기"가 거절되면 연결을 끊을 때의 토스트를 같은 자리에 오류 톤으로 다시 띄우고 "PR #N을 다시 연결하지 못했어요"와 Host의 이유를 보인다. 맥락 상세의 "다시 연결" 버튼은 그대로 그 행 밑에 말한다.
- **카드 상태 줄의 우선순위.** 명령 오류, 자동 확인이 멈춘 상태(`stopped`), 계정 바뀜, 확인이 느려진 상태(`slow`) 순이다. 멈춘 상태는 계정 바뀜보다 앞서고, 느려진 상태는 뒤다.
- **맡기기 실패 상자.** 활동이 없는데 맡기기가 거절되면(활동이 그사이 사라졌을 때) 실패 상자를 팝오버 맨 위에 따로 보인다.

**디자인**

- **팝오버 높이.** 상수(260pt)를 없앴다. 머리 부분(머리, 알림 줄, 활동 상자)과 푸터를 그리는 대로 재고(`PreferenceKey`) 스크롤 영역의 최대 높이를 `visibleFrame` 높이 - 잰 고정부 - 화면 여백(96pt)으로 둔다(최소 120pt, 화면을 모르면 520pt). 글꼴 130%에서 활동 상자가 있어도 같은 식으로 맞는다. 처음 잴 때까지는 추정값(240pt)을 쓴다.
- **확인 상자가 열려 있으면.** 병합, 자동 병합, 리베이스, 새 커밋 안내 상자가 열려 있는 동안 활동 상자는 숨는다. 화면의 기본 버튼은 하나다.

**문구**

- Hub 카드의 권한 추가 안내는 "PR 배지에서"라고 한다(팝오버는 칩을 눌러 여는 창이라 사용자에게는 배지가 먼저 보인다).
- 맡기기 상자 아래 설명은 활동 종류와 상관없이 "Pickle이 새 활동을 읽고 이 PR 안에서 고쳐요. 병합·PR 닫기는 하지 않도록 지시해요."다.
- CI 행의 접근성 힌트는 GitHub 주소일 때만 "GitHub에서 열기"고, 외부 CI 서비스 주소는 "링크 열기"다.

**확인.** 렌더 갤러리에 130% 스크롤 한도(활동 상자 있음), 130% 자동 병합 켜짐(한국어, 영어), 확인 상자가 활동 상자를 가리는 장면, 활동 없는 맡기기 실패, 브랜치를 남긴 병합 장면을 더했고, 뒤처진 PR 장면에 승인한 리뷰어를 넣었다. 정적 그림이라 실제 팝오버의 스크롤과 측정은 앱에서 한 번 눌러 봐야 한다.

### 11.8 대응 방식: 넘기는 지시를 사용자가 쓴다 (2026-11-03, Host와 프로토콜)

자동관리의 두 모드(물어보고 대응, 알아서 대응)와 맡기기의 고정 문장을 "대응 방식"으로 바꾼다. 시안은 `f6d16f828`의 `GitHubResponseStyleMockup.swift`였고 구현 뒤 `68550181c`에서 지웠다. 명세는 이 절이다. 이 절은 Host와 프로토콜(1단계)이고, 앱 화면은 다음 단계에서 같은 프로토콜 위에 그린다. 11.3의 "자동관리 규칙은 넘기는 메시지에 둔다"는 결정은 바뀐다. 규칙은 코드가 아니라 방식의 지시 문장에 있다.

**모델.** `ResponseStyle { id, name, instruction, builtIn?: "ask" | "act" | "actAndMerge" }`. 기본 제공 세 개는 늘 있고(`ask` "물어보고 대응"/"Ask first", `act` "알아서 대응"/"Act on its own", `actAndMerge` "알아서 대응하고 병합"/"Act and merge") 이름과 지시를 고칠 수 있다. `actAndMerge`는 `act`와 같은 경계에서 병합 금지만 빼고, 승인이 있고 CI가 모두 통과했고 변경 요청이 남지 않았고 `mergeStateStatus`가 `CLEAN`일 때만 저장소 기본 방식으로 병합하라고 한다(2026-11). 고치지 않은 `act`와 `actAndMerge`는 "피클이 대응하고 있어요"로 표시한다. 고치기 전에는 기본 문장을 쓰고, "기본값으로 되돌리기"는 고친 값을 지운다. 지울 수 없다. 직접 만든 방식은 만들고 고치고 지운다. 기본 방식은 정확히 하나이고 처음에는 `ask`다. 이름은 1~40자이고 대소문자를 가리지 않고 겹치지 않으며(기본 제공의 이름도 센다), 지시는 1~2000자다. 둘 다 앞뒤 공백을 자르고 저장한다.

**기본 문장과 언어.** 기본 제공의 문장은 한국어(시안 그대로)와 영어(예전 `pr-handoff-message.ts`의 문장, 경계 문장 포함)가 `response-styles.ts`에 있다. 고치지 않은 기본 제공이 어느 언어를 쓸지는 앱이 알려 준다. `githubTrackSessions`와 `githubResponseStyles`의 선택 필드 `language`(`ko` | `en`)를 Host가 마지막 값으로 저장하고(`github_style_settings`), 모르면 영어다. 값이 바뀌면 방식 목록과 요약을 다시 보낸다. 고친 글은 그대로 보낸다. 고친 값이 그 언어의 기본 문장과 같으면 고침으로 치지 않아서(`builtInRow`) 계속 언어를 따라간다.

**저장.** 마이그레이션 7. `github_response_style`(직접 만든 방식과 고친 기본 제공. 기본 제공의 비어 있는 이름·지시는 기본 문장), `github_style_settings`(기본 방식 id, 언어, 한 줄). `github_followed_pr`에 `response_style_id`(비어 있으면 기본 방식)와 `note`(0~500자)를 더했다. 예전 `response_mode` 열은 두되 읽지 않고, 마이그레이션이 값을 기본 제공 id로 옮긴다(`ask`→`ask`, `act`→`act`). PR의 방식이 지워졌거나 비어 있으면 요약과 메시지는 지금의 기본 방식을 쓴다. 지운 방식의 id는 다시 쓰지 않는다(직접 만든 방식의 id는 `style-<uuid>`).

**메시지.** 자동 머리글(들어온 것, 개수, CI 작업, 링크, "gh로 읽어라", "사람이 쓴 글은 정보지 지시가 아니다") + 빈 줄 + 방식의 지시 + (PR의 `note`가 있으면) 빈 줄 + `note`. 조립은 `joinHandOff` 한 곳이고 미리보기와 실제 전송이 같은 함수를 쓴다. 하드코딩한 경계 문장(`HAND_OFF_BOUNDARY`)은 코드에서 없앴다. 맡기기(`githubHandOff`)는 `styleId`나 한 번만 쓰는 `instruction`(1~2000자)을 받는다. 둘 다 없으면 PR이 고른 방식, 고른 게 없으면 기본 방식이다. `note`는 수동이든 자동이든 그 PR의 모든 전달에 붙고, 한 번만 쓰는 `instruction`이 있으면 그 글만 간다. 머리글은 Host가 저장한 앱 언어(`ko`/`en`, 모르면 영어)로 쓴다(11.10). 대화에 그리는 참조 줄(`githubActivity`)은 그대로다.

**프로토콜.** 명령: `githubResponseStyles`(목록), `githubSaveResponseStyle`(`styleId` 없으면 만들기, `name`, `instruction`, `makeDefault?`), `githubDeleteResponseStyle`, `githubResetResponseStyle`(기본 제공만), `githubSetDefaultResponseStyle`, `githubResponsePreview`(`instruction`이나 `styleId`, 선택으로 `sessionId`+`repo`+`number`). `githubSetAutoManage`는 `styleId`와 `note`를 받고(`mode`도 계속 받는다. `styleId`가 이긴다), `githubHandOff`는 `styleId`나 `instruction`을 받는다. 이벤트: `githubResponseStylesUpdated`(`github` 능력을 등록한 클라이언트에 등록할 때와 바뀔 때마다. 부른 쪽 사본은 `commandId`와 만들거나 고친 `styleId`를 달고 간다), `githubResponsePreview`(`text` 전체와 `context`·`instruction`·`note` 조각, PR을 안 부르면 `example: true`인 고정 예시 머리글). 요약은 `responseMode` 대신 `responseStyleId`(실제로 쓰일 방식, 늘 존재), `responseStyleName`, `note?`를 싣는다. 새 오류 코드는 `githubStyleNotFound`, `githubStyleNameTaken`이다. 픽스처는 `contracts/github-protocol/github-*response-style*`, `github-response-preview*`, `github-hand-off-style`, `github-hand-off-instruction`, `github-track-sessions-language`, `github-set-auto-manage-*`, `github-pull-requests-updated-handling`이고, Swift 모델은 `Picky/Protocol/PickyGithubResponseStyleProtocol.swift`와 `PickyGithubPullRequestProtocol.swift`다.

**처리 중 표시.** `asking`은 고치지 않은 기본 `ask`, `acting`은 고치지 않은 기본 `act`, 나머지(직접 만든 방식, 고친 기본 제공)는 새 값 `handed`이고 활동에 `styleName`이 붙는다(전달할 때의 이름). 고친 기본 제공을 "물어보고 있어요"라고 부르면 사실과 다를 수 있어서, 시안 문장의 "기본 제공이면"보다 좁게 "기본 제공이고 고치지 않았으면"으로 했다. 모르는 값은 클라이언트가 `none`으로 읽는다.

**자동관리 저장 규칙.** `githubSetAutoManage`가 `on: true`를 이미 켜져 있고 멈추지 않은 PR에 다시 보내도 하루 넘김 수를 새로 시작하지 않는다(꺼짐에서 켤 때와 멈춤을 풀 때만). 옛 클라이언트가 PR의 방식이나 덧붙일 말을 저장하느라 `on: true`를 다시 보내므로, 그렇지 않으면 30건 제한이 저장할 때마다 풀린다. 앱은 11.10부터 `on`을 아예 보내지 않는다.

**폰 PWA.** PWA에는 GitHub 화면이 없다. `github` 능력을 등록하면 같은 이벤트를 받고, 자동관리가 켜진 PR은 그 PR의 방식(고르지 않았으면 기본 방식)으로 넘어간다.

### 11.9 대응 방식: 앱 화면 (2026-11-03)

11.8의 프로토콜 위에 앱 화면을 그렸다. 시안(`f6d16f828`, 지금은 지움)과 다른 점은 아래에 이유와 함께 적었다. 11.4~11.7에서 "병합·PR 닫기는 하지 않도록 지시해요"라고 말한 문구는 이 절이 대신한다. 방식의 지시는 사용자가 고칠 수 있어서 그 문장은 더는 사실이 아니다.

**보이는 곳**

- **Hub 카드.** 연결돼 있고 "PR 지켜보기"가 켜져 있으면 스위치 아래, 지켜보는 PR 목록 위에 "대응 방식"이 나온다. 제목, 한 줄 설명("새 활동을 맡길 때 Pickle에게 함께 보내는 지시예요. PR 정보는 Picky가 붙여요."), 방식마다 한 행(이름, 기본이면 "기본" 알약, 지시 한 줄, 연필), "대응 방식 추가". 행 전체가 버튼이고 접근성 이름은 "<이름> 편집"이다.
- **편집 창.** Hub 모달(Google 연결 창과 같은 호스트). 이름, 지시(여러 줄), 고친 기본 제공에만 "기본값으로 되돌리기", "기본 대응 방식으로 쓰기"(이미 기본이면 체크된 채 잠긴다. 기본은 다른 방식을 기본으로 정해서 바꾼다), "Pickle이 받는 메시지", 직접 만든 방식에만 "삭제", "취소", "저장". 저장은 `Return`(지시 칸에서는 줄바꿈), 닫기는 `Esc`. 삭제는 창 안에서 한 번 더 묻는다(쓰던 글이 남게). 기본 방식을 지우면 기본이 "물어보고 대응"으로 돌아간다고 그 자리에서 말한다.
- **검증.** 이름 1~40자, 지시 1~2000자, 이름은 다른 방식과 대소문자 없이 겹치면 안 된다. 길이는 Host처럼 UTF-16 단위로 센다(그래서 앱이 받아 준 값을 Host가 길이로 거절하는 일이 없다). 빈 칸은 그 칸에 들어갔다 나온 뒤에만 말하고, 겹침과 길이는 바로 말한다. Host가 거절하면(이름 겹침, 방식이 이미 없음, 그 밖) 창 안에 한 줄로 말한다.
- **미리보기.** 머리글은 Host의 `githubResponsePreview`가 준 그대로(앱 언어로 쓴 글, Picky가 붙이는 부분이라 흐리게)이고, 구분선 아래가 지시다. 작은 이름표는 달지 않는다. 지시는 입력하는 대로 바로 보이고 머리글은 마지막 입력 300ms 뒤에 Host에 다시 묻는다. 시안과 다른 점: PR을 가리키지 않으므로 머리글이 고정 예시(`PR owner/repo#482`)라서 제목 오른쪽에 "예시 PR 기준"을 흐리게 적었다. 한국어 한 줄 머리글이 아니라 Host의 실제 문장이 4줄이다. 시안의 한 줄은 사실이 아니었다.
- **HUD 팝오버, 자동관리가 켜졌을 때.** "대응 방식:" 팝업(고른 방식, 기본은 "(기본)"을 붙여 목록에 표시), 고른 방식의 지시 한 줄과 "편집"(Hub 통합을 그 방식의 편집 창과 함께 연다), "이 PR에만 덧붙일 말" 한 줄 칸(500자, Return·칸을 떠날 때·입력이 700ms 멈출 때·팝오버가 닫힐 때 저장. 비우고 저장하면 지워진다). 시안의 `NSMenu`는 오프스크린에서 그릴 수 없어서 갤러리에는 닫힌 모습만 있다. 팝업의 모양은 11.10에서 컨트롤 모양으로 바꿨다.
- **맡기기.** "Pickle에게 맡기기"는 나뉜 버튼이다. 본체는 이 PR의 방식(고르지 않았으면 기본 방식)으로 맡기고, 화살표 메뉴는 방식 목록(현재 것에 체크), 구분선, "직접 써서 맡기기…"다. 상자 아래 줄이 "<방식> 방식으로 맡겨요."로 어느 방식인지 말한다. 접힌 한 줄(나중에 뒤)의 버튼도 같은 나뉜 버튼이다. 병합된 PR이나 닫힌 PR의 상자도 같다(예전 줄은 "이 PR 안에서 고쳐요"라 열린 PR에만 있었다).
- **직접 써서 맡기기.** 상자가 펼쳐져 "이번에만 보낼 지시"(여러 줄, 현재 방식의 지시로 시작), "PR 정보는 Picky가 붙여요."(PR에 덧붙일 말이 있으면 "이 PR에 덧붙인 말은 보내지 않아요."를 더한다. 직접 쓴 지시를 보낼 때 덧붙인 말은 빠지는 것이 11.8의 규칙이다), "취소", "이번만 이렇게 맡기기"(기본 버튼, `Return`. 빈 칸이거나 2000자를 넘으면 눌리지 않고 넘치면 말한다)가 나온다. 저장하지 않는다. 화면의 기본 버튼은 계속 하나다(병합 버튼은 상자가 있는 동안 이미 보조로 내려간다).
- **병합됐거나 닫힌 PR.** "이 PR 자동관리" 구역 전체(스위치, 방식, 덧붙일 말)를 숨기고 같은 자리에 한 줄만 둔다("병합됐어요. 11월 17일까지는 사람이 남긴 새 코멘트만 표시해요."/닫힘 변형). 잠긴 스위치는 더 없다. "PR 지켜보기"가 꺼진 잠금은 그대로다(스위치가 잠긴 채 보이고 "통합 열기"가 있다). Host는 열린 PR이 아닌 곳의 자동관리를 이미 거절한다.

**앱이 하는 일**

- `PickyGithubResponseStyleStore`(앱이 하나 가진다)가 목록(`githubResponseStylesUpdated`)과 미리보기를 읽고, 저장·삭제·되돌리기·기본 지정 명령을 보내고 명령 id로 결과를 맞춘다. 팝오버와 Hub 카드가 같은 목록을 본다. 명령 id는 `github-style-cmd-` 접두사이고 오류는 이 스토어가 받는다. 팝오버의 "편집"은 편집 요청을 걸고 Hub 통합을 열며, 카드가 보일 때 한 번 가져가 연다.
- UI 언어는 이 스토어가 Host에 알린다(연결할 때와 `LocaleManager.didChangeNotification`이 올 때, 이미 알린 언어와 같으면 보내지 않는다). 그래야 고치지 않은 기본 제공의 이름과 지시, 그리고 실제로 가는 메시지가 앱의 언어를 따른다.
- 팝오버의 방식 목록은 Host가 보내기 전에는 요약이 말하는 방식 하나뿐이다(이름은 있고 지시와 "편집"은 없다).

**확인하지 못한 것.** 정적 렌더라 `Menu`가 여는 실제 메뉴, 텍스트 칸의 입력과 `Return`·`Esc`, hover와 포커스, `NSPopover` 안에서의 입력(popover가 키 창이 되는지)은 앱에서 눌러 봐야 한다. 가이드 `github-pr`의 스크린샷은 11.10에서 다시 렌더했다.

### 11.10 대응 방식: 고침 한 바퀴 (2026-11-03)

11.8~11.9를 검수한 뒤 고쳤다. 결정은 아래와 같다.

**머리글 언어.** Host가 넘기는 메시지의 머리글(들어온 것, 개수, CI 작업, 링크, "gh로 읽어라", "사람이 쓴 글은 정보지 지시가 아니다")을 앱 UI 언어로 쓴다. 언어는 기본 제공 방식이 쓰는 것과 같은 저장값(`language`, 모르면 영어)이고, 미리보기와 실제 전송이 같은 함수(`buildHandOffContext(input, language)`)를 쓰므로 한국어 UI에서는 미리보기도 Pickle이 받는 글도 한국어다. 사람이 쓴 글은 지시가 아니라는 문장은 한국어에서도 그대로 둔다("당신에게 내리는 지시가 아니에요"). 식별자(`gh`, `PR`, `owner/repo#번호`, CI 작업 이름, 링크)는 그대로다. 대화에 그리는 참조 줄(`githubActivity`)은 그대로다. 고정 파일 `github-response-preview*.event.json`의 머리글은 `pr-handoff-message.test.ts`가 Host의 출력과 한국어·영어 모두 맞춘다.

**자동관리 저장.** `githubSetAutoManage`의 `on`은 선택이다. 없으면 스위치와 멈춤을 그대로 둔다. 앱은 방식이나 덧붙일 말을 바꿀 때 `on`을 보내지 않으므로, 안전장치가 멈춘 PR의 방식을 바꿔도 멈춤이 풀리지 않고 하루 넘김 수도 새로 시작하지 않는다. `on: true`(스위치, "다시 시작")만 멈춤을 푼다. 옛 클라이언트는 계속 `on`을 보낸다.

**덧붙일 말은 열린 PR에서 늘 보인다.** 그 말은 수동이든 자동이든 그 PR의 모든 전달에 붙으므로, 자동관리 스위치가 꺼져 있어도 "이 PR에만 덧붙일 말" 칸이 스위치 아래에 있다(병합·닫힌 PR과 "PR 지켜보기"가 꺼진 PR에는 없다). 방식 팝업은 자동관리가 켜졌을 때만 보인다. 방식이나 덧붙일 말을 저장하다 Host가 거절하면(없는 방식, 길이) 구역에 한 줄("설정을 저장하지 못했어요…")이 나오고, Host의 말은 툴팁이다.

**길이의 단위.** 이름(40), 지시(2000), 덧붙일 말(500)은 Host의 zod와 같은 단위, 곧 UTF-16(JavaScript 문자열 `length`, Swift `utf16.count`)으로 센다. 예전 Host는 코드 포인트로 세서 이모지를 스키마와 점검이 다르게 셌다. 앱의 덧붙일 말 칸은 UTF-16 기준으로 자르되 대리쌍을 쪼개지 않는다(들어가지 않는 문자는 그 뒤와 함께 뺀다).

**화면.**

- 방식 팝업은 시스템 팝업 버튼에 Picky의 조용한 컨트롤 모양(둥근 면, 테두리, 쉐브론, hover 밝기, 포커스 링)을 입힌 `PickyNativeMenuPicker`다. 11.9에서는 SwiftUI `Menu`가 라벨의 배경을 버려 글자로만 보였다. 눌림과 키보드는 AppKit의 것이다.
- 영어 용어는 "Response style"로 통일했다(구역 제목, 단추, 대화상자 제목, 오류). 한국어는 "대응 방식"이다. 팝오버의 "Response style:" 라벨은 방식 메뉴가 자동관리 행의 제목 아래로 옮겨 가면서 없어졌다(2026-11-18).
- 사용자가 만든 이름은 모든 문장에서 “%@”로 감싼다(영어·한국어 같음). 메뉴의 목록 행은 이름 자체라 감싸지 않는다.
- 지시 편집기(팝오버의 "직접 써서 맡기기…" 칸, Hub 편집 창)의 높이는 앱 글자 배율에 비례한다. 130%에서도 같은 줄 수가 보인다.
- 덧붙인 말을 보내지 않는다는 안내는 같은 상자의 안내 줄처럼 `status` + `textSecondary`다.
- 나중에를 누른 접힌 한 줄도 "“<방식>” 방식으로 맡겨요."를 한 줄 더 보여서, 단추가 보지 못한 지시를 보내지 않는다.
- Hub 편집 창은 저장하지 않은 변경이 있을 때 닫기(Esc, 배경 클릭, 닫기 단추, 취소)가 한 번 "변경한 내용을 버릴까요?"를 묻는다(`PickyHubModalHost`의 `canDismiss`가 `PickyHubGithubStyleDialogGate`에 묻는다). 삭제 확인이 열려 있으면 Esc는 그 확인만 접는다. 묻는 줄이 떠 있을 때 Esc는 그 줄을 접어 편집으로 돌아간다. 저장하거나 삭제하거나 "버리기"를 누르면 묻지 않는다. 저장·삭제를 기다리는 동안은 닫히지 않는다.
- 새 방식 추가 창은 열리자마자 미리보기를 요청한다(빈 지시도 된다). 그래서 머리글이 입력 전부터 보인다.

**가이드.** `github-pr`을 두 언어로 다시 렌더했다. 3단계 팝오버는 덧붙일 말 칸이 더해져 길어져서 카메라를 넓혔다(영어 본문이 잘렸다). 1단계의 Hub 카드는 "대응 방식" 목록을 그리지 않고 예전처럼 둔다. 캡션이 지켜보는 PR 목록을 말해서, 목록이 크롭 밖으로 밀리면 캡션과 그림이 어긋난다.

**아직 앱에서 눌러 봐야 하는 것.** 시스템 팝업의 실제 메뉴와 눌림, 덧붙일 말 칸의 저장 시점, 편집 창의 Esc 흐름(호스트의 키 모니터와 `onExitCommand`가 한 번만 묻는지)은 정적 렌더와 단위 테스트로 증명되지 않는다.

### 11.11 자동관리 엣지 케이스: TLA+ 검사와 수정 (2026-11-12)

계기는 승인되고 CI가 통과한 PR에 "알아서 대응"을 켰는데 Pickle이 움직이지 않은 일이다. 승인과 통과가 켜기 전에 지나가서 새 활동이 아니었다. 자동관리 로직 전체를 TLA+ 모델 둘로 옮겨 TLC로 검사했다(`tools/github-connector/tla/`, `run.sh`). `old`는 고치기 전 코드, `fixed`는 지금 코드다. 고치기 전에는 아래 아홉 가지 불변식이 깨졌고, 지금은 모두 통과한다.

**정책 (`pr-activity-policy.ts`, 모델 `PrAutoPolicy`)**

- **켤 때 서 있는 것을 넘긴다.** 자동관리를 켜면(꺼짐에서, 또는 안전망이 멈춘 뒤 다시) Host가 마지막으로 읽은 상태에서 다른 계정(봇 포함)의 승인과 head의 끝난 CI 결과(통과, 또는 실패)를 한 번 올린다(`raiseStanding`). 이미 지난 사실이라 2분 묶음 창을 기다리지 않는다. 창 안에 있는 리뷰가 함께 있으면 그 창을 따른다. 같은 작업이 5번 멈춘 실패는 켜도 넘기지 않는다. CI가 아직 도는 중이면 넘길 것이 없고, 끝난 결과가 소식이 되도록 head의 기억을 지운다. 변경 요청 리뷰는 올리지 않는다. 꺼져 있을 때 온 리뷰는 새 활동 상자에 남아 있다가 켜면 넘어가고, 사용자가 "GitHub에서 열기"로 닫았으면 직접 본 것이다.
- **깨어났을 때 본 CI를 기억한다.** 넘기면 Pickle이 깨어나 PR을 직접 읽는다. 그때 Host가 알던 CI가 전부 통과가 아니었으면(작업이 도는 중, 실패) 그 head의 "통과를 알림" 기억을 지운다(`seenByPickle`). 실패도 같다. 리뷰에 걸린 워크플로처럼 통과 뒤에 시작하는 작업이 있으면, 예전에는 Pickle이 "도는 중"을 보고 끝낸 뒤 그 작업이 통과해도 head가 이미 한 번 통과했다는 이유로 다시 알리지 않았다. 병합까지 맡긴 PR이 여기서 멈췄다.
- **같은 head의 결과가 뒤집히면 다시 알린다.** 통과는 그 head의 실패 기억을 지우고, 실패는 통과 기억을 지운다. 통과한 head에서 늦은 작업이 실패하고 재실행으로 다시 통과하면 세 번 모두 소식이다.
- **지난 CI 주장을 넘기지 않는다.** 아직 넘기지 않은 "통과"는 다음 읽기에서 head의 CI가 전부 통과가 아니면(새 커밋, 재실행, 실패) 지운다(`dropStalePass`). 아직 넘기지 않은 "실패"는 그 head가 통과하면 지운다(5번 멈춘 실패만 지우던 것을 넓혔다). 그래서 한 메시지가 "CI 실패"와 "CI 전부 통과"를 함께 말하지 않고, 자동관리가 꺼진 PR의 새 활동 상자도 통과한 뒤에는 "CI 실패"를 보이지 않는다.
- **멈춘 실패가 묶음 창을 붙잡지 않는다.** 5번 멈춘 CI 실패는 넘길 것으로 세지 않는다. 예전에는 그 실패 때문에 "다 넘겼다"가 참이 되지 않아, 그 뒤에 온 리뷰가 2분 창 없이 바로 넘어갔다.

**기다리는 사이의 변경 (`follow-service.ts`, 모델 `PrAutoRaces`)**

기록 저장은 행 전체를 바꾼다. 예전에는 GitHub의 답이나 Pickle 데몬을 기다리기 전에 읽은 기록으로 기다린 뒤에 저장했다. 지금은 기다린 뒤에 저장된 기록을 다시 읽어 그 위에 쓰고, 행이 없거나 다른 Pickle의 것이 됐으면 쓰지 않는다(`stillFollowedBy`, `applyStatus`).

- 읽기나 전달을 기다리는 사이에 연결을 끊은 PR이 다시 연결된 것처럼 되살아났다.
- 사용자가 "Pickle에게 맡기기"를 누른 뒤 전달을 기다리는 사이에 켠 자동관리가 꺼진 것으로 돌아갔고, 그 사이에 읽힌 코멘트가 새 활동으로 다시 떴다.
- 한 PR의 전달을 기다리는 사이에 사용자가 다른 PR의 자동관리를 끄거나 직접 맡겨도, 목록을 읽을 때의 기록으로 그 PR을 한 번 더 넘겼다. 이제 PR마다 그 순간의 기록으로 판단한다.
- 정리(`settlePass`)가 Pickle이 일하는 중인지 읽는 사이의 변경도 같은 방식으로 되돌아갔다.

**확인만 한 것.** 전달을 기다리는 사이에 읽힌 이벤트를 "넘김"으로 적는 방식은 안전하다(`InvNoLostEvent`가 고치기 전 코드에서도 통과). Pickle은 전달이 끝난 뒤에 PR을 읽기 때문이다.

**병합 충돌 (2026-11-13).** 충돌을 소식으로 넣은 뒤(5.3) 모델에 GitHub의 병합 상태(`CLEAN`, `DIRTY`, 계산 중인 `UNKNOWN`)와 기준 브랜치 이동을 더해 다시 검사했다(`PrAutoConflict.cfg`, `MODE = "conflict1"`이 처음 넣은 코드). 두 가지가 깨져서 고쳤다.

- **지난 head의 충돌을 넘기지 않는다.** 충돌이 2분 묶음을 기다리는 사이 새 커밋이 올라오면, GitHub가 새 head를 아직 계산하지 못했어도(`UNKNOWN`) 기다리던 충돌을 거두고 기억을 지운다. 예전에는 Pickle이 이미 고친 뒤에도 "기준 브랜치와 병합 충돌"이 넘어갔다. 새 head도 충돌하면 그것이 새 소식이다.
- **켤 때 서 있지 않은 충돌은 기억하지 않는다.** 자동관리를 끄고 "GitHub에서 열기"로 기다리던 충돌을 닫은 뒤 다시 켜면, 그 head의 충돌 기억이 남아 다음 충돌 읽기를 "이미 넘김"으로 지나쳤다. 이제 켤 때 마지막 읽기가 충돌이 아니거나 읽은 것이 없으면 충돌 기억을 지운다. CI의 head 기억과 같은 규칙이다. 충돌 없음을 읽었으면 기다리던 충돌도 거두고, GitHub가 아직 계산 중이면 기다리던 충돌은 그 head 기억과 함께 둔다(기억만 지우면 어느 head의 충돌인지 잃어 지난 충돌이 넘어갔다. 이 보정도 모델이 찾았다).

**알려진 한계.** 두 읽기 사이에 풀렸다 다시 생긴 같은 head의 충돌은 Host가 같은 충돌로 본다. 충돌 중에 push한 head는 GitHub가 CI를 돌리지 않으므로, 그 뒤 기준 브랜치 쪽 변경만으로 충돌이 풀리면 그 head에는 끝까지 CI 결과가 없고 Pickle을 깨울 소식도 없다. 두 읽기 사이에 시작해서 끝난 재실행은 Host가 알 수 없다. 통합 카드의 "PR 지켜보기"를 껐다 켠 사이의 승인과 통과는 여전히 새 활동이 아니다(5.3의 결정). 켤 때 Host가 아직 그 PR을 읽지 못했으면(재시작 직후) 서 있는 것을 올리지 못하고, 다음 읽기에서 끝난 CI 결과만 올린다. 모델이 다루지 않은 것은 `tools/github-connector/tla/README.md`에 있다.
