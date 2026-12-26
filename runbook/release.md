# Runbook: Picky 릴리즈

사용자가 "릴리즈" / "release" / "릴리즈 해줘"라고 하면 Picky 레포(`github.com/Jonghakseo/picky`)에 아래 절차로 릴리즈를 만든다. **confirm 단계 없이 끝까지 자동으로 진행한다.** 채널을 지정하지 않은 일반 릴리즈 요청은 beta로 처리하고, "스테이블"을 명시한 요청만 stable로 처리한다.

## 0. 버전 정책

향후 생성하는 태그에는 다음 규칙을 적용한다. GitHub Release는 만들지 않는다. 배포 파일과 appcast는 `dl.picky.day`에만 있다.

| 채널 | Git 태그 | 앱 `MARKETING_VERSION` |
| --- | --- | --- |
| beta | `X.Y.Z-beta.N` | `X.Y.Z` |
| stable | `X.Y.Z` | `X.Y.Z` |
| alpha(공개 CI 사용 시) | `X.Y.Z-alpha.N` | `X.Y.Z` |

- 태그에는 `v` 접두사를 붙이지 않는다.
- stable 태그에 `-stable`을 붙이지 않는다.
- beta 번호 `N`은 1부터 시작하고 같은 버전 트레인에서 1씩 증가시킨다. 어느 자리를 올릴지는 2절의 버전 증가 규칙을 따른다.
- `CFBundleVersion`/build number는 같은 채널의 후속 소스에서 감소하면 안 된다. 같은 커밋을 beta에서 stable로 승격할 때는 명시적으로 같은 build number를 공유할 수 있다.
- 이미 존재하는 숫자형 beta 태그와 `*-stable` 태그는 이름을 바꾸거나 삭제하지 않는다.
- 과거 legacy 태그의 재빌드는 로컬 릴리즈 스크립트가 지원하지 않는다. 새 릴리즈는 항상 canonical 태그로 낸다.
- 공개된 태그는 이동하거나 덮어쓰지 않는다. 추가 수정이 필요하면 2절 규칙으로 다음 버전을 정한다.

예시:

```text
0.8.5-beta.1 → 0.8.5-beta.2 → 0.8.5
0.8.6-beta.1 → 0.8.6
```

## 1. user-manual 동기화 확인

태그를 만들기 **전에** 매뉴얼 동기화 여부부터 확인한다.

1. 기준 태그 이후 변경사항과 머지된 PR을 훑어서 `docs/user-manual.md` 업데이트가 필요한지 확인한다.
2. 사용자 노출 동작·단축키·탭·설정·저장 경로·외부 의존성이 바뀌었으면 매뉴얼을 갱신하고 **자기 변경분만** 커밋 → push한다.
3. 매뉴얼 동기화가 빠진 상태에서 릴리즈 태그를 먼저 만들지 않는다. 공개된 태그에 누락을 발견하면 태그를 이동하지 말고 다음 버전에서 정정한다.

## 2. 현재 릴리즈와 기준 태그 확인

```bash
git fetch --tags origin
git tag --sort=-v:refname | head -20
curl -fsSL https://dl.picky.day/appcast.xml | grep -E "<sparkle:(shortVersionString|channel)>" | head -12
```

### Beta 버전 결정 (버전 증가 규칙)

직전 릴리즈 태그(beta든 stable이든 가장 최근 태그) 이후 커밋을 모아 아래 표의 **가장 높은 단계 하나**를 적용한다. 판단은 사람의 감이 아니라 커밋 타입과 diff로 한다.

```bash
git log <previous-release-tag>..HEAD --oneline --no-merges
git diff --stat <previous-release-tag>..HEAD
```

| 단계 | 조건 | 다음 태그 |
| --- | --- | --- |
| minor | 호환성 영향이 하나라도 있음 | `X.(Y+1).0-beta.1` |
| patch | 호환성 영향은 없고 `feat:` 커밋이 하나라도 있음 | `X.Y.(Z+1)-beta.1` |
| beta.N | 위 둘 다 없음 (`fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `ci`, `build`, `style`만 있음) | `X.Y.Z-beta.(N+1)` |

호환성 영향으로 보는 경우:

- `feat!:`·`fix!:` 같은 `!` 표기나 `BREAKING CHANGE` 푸터가 있는 커밋
- Picky.app ↔ picky-agentd 프로토콜 비호환(구버전 앱과 신버전 daemon, 또는 그 반대가 함께 동작하지 않음)
- 저장 데이터·설정 파일·세션 형식이 바뀌어 마이그레이션이 필요하거나 이전 버전으로 되돌리면 읽지 못함
- 최소 macOS 버전 상향, 번들 Node/Pi SDK 변경으로 기존 사용자 확장·플러그인·MCP 구성이 깨짐
- 업데이트 경로 변경(appcast URL, Sparkle 키, 번들 identifier, 채널 판정)
- `picky` CLI, Pi handoff 확장, 플러그인/스킬이 의존하는 공개 계약의 비호환 변경

세부 규칙:

- 섞여 있으면 높은 단계가 이긴다: minor > patch > beta.N.
- 올린 자리 아래는 초기화한다. minor면 patch는 `0`, beta 번호는 `1`. patch면 beta 번호는 `1`.
- 내부 구조 변경(리팩터링, 모듈 분리, 의존성 정리)은 위 호환성 목록에 해당하지 않으면 minor 사유가 아니다. 커밋 타입대로 판단한다.
- 커밋 타입만 보고 끝내지 않는다. 프로토콜(`agentd/src/protocol.ts`, `Picky/Protocol/PickyAgentProtocol.swift`, `contracts/`), 저장 형식·마이그레이션, `Info.plist`의 Sparkle 키, 최소 OS·런타임 버전 파일이 바뀌었으면 diff를 열어 호환성 영향을 확인한다.
- 사용자가 버전을 직접 지정하거나 "마이너"·"patch"를 명시하면 그 지시를 따른다. 단, 호환성 영향이 있는데 minor보다 낮게 요청하면 근거를 들어 한 번 알린다.
- 애매하면 낮은 단계를 고르고, 릴리즈 노트 Highlights 아래에 버전 결정 근거(해당 커밋)를 한 줄 적는다.

예시:

```text
0.12.0-beta.1 이후 fix만 있음            → 0.12.0-beta.2
0.12.0-beta.2 이후 feat 1개 + fix 3개     → 0.12.1-beta.1
0.12.1-beta.1 이후 protocol 비호환 변경   → 0.13.0-beta.1
0.12.1 stable 이후 fix만 있음            → 0.12.2-beta.1
```

- 직전 태그가 stable이면 beta.N 단계라도 같은 숫자 버전을 재사용할 수 없으므로 patch를 올린다.

### Stable 버전 결정

- 검증을 마친 beta의 숫자 버전을 그대로 사용하되 suffix를 제거한다. 예: `0.8.5-beta.2 → 0.8.5`.
- stable 태그는 선택한 최종 beta와 같은 커밋을 가리켜야 한다.
- beta 이후 코드나 문서가 바뀌었다면 기존 버전을 재사용하지 말고, 위 버전 증가 규칙으로 다음 beta를 내 다시 검증한다.

## 3. 릴리즈 노트 작성

릴리즈 노트는 저장소 밖 파일(예: `$TMPDIR/picky-<tag>-notes.md`)에 쓰는 초안이다. GitHub Release에 올리지 않는다. stable은 5.1절에서 picky.day 변경 기록의 원문이 되고, beta·stable 모두 6절 보고의 주요 노트가 된다.

### Beta

직전 beta(없으면 직전 실제 stable) 이후 변경사항을 기록한다.

```bash
git log <previous-release-tag>..<new-beta-tag-or-HEAD> --oneline --no-merges
```

### Stable

**직전 실제 stable 배포 태그부터 새 stable 태그까지** 누적 변경사항을 기록한다. 중간 beta의 모든 변경사항이 포함되어야 한다.

```bash
git log <previous-stable-tag>..<new-stable-tag-or-HEAD> --oneline --no-merges
```

기존 마지막 stable이 legacy 태그(예: `0.7.25-stable`)여도 비교 기준으로 그대로 사용한다.

릴리즈 노트 템플릿:

```markdown
## Highlights
- (사용자 임팩트가 큰 변화 1~3줄)

## Changes
- (그 외 커밋을 type prefix를 살려 정리)
```

릴리즈 노트 작성 시 사용자에게 다시 묻지 않는다.

## 4. 태그 push + 로컬 릴리즈 실행

빌드·서명·노타라이즈·배포는 이 맥에서 `scripts/release-local.sh`가 한다. WindowServer UI 게이트는 stable 태그에서 빌드가 끝난 뒤 일회용 로컬 VM(`scripts/vm-ui-gate/run.sh --source <태그 worktree>`)에서 돌고, 통과해야 배포한다. 사용자가 GitHub(GHA)로 하라고 할 때만 `--github-ui-gate`를 붙여 `isolated-ui-tests.yml`을 쓴다. beta·alpha는 UI 게이트 없이 배포하고(2026-10 결정), 같은 커밋의 stable에서 게이트를 통과해야 한다. 골든 VM이 없으면 먼저 `scripts/vm-ui-gate/provision-golden.sh`를 실행한다(`docs/test-desktop-isolation.md`).

### Beta

```bash
git tag -a <X.Y.Z-beta.N> -m "<X.Y.Z-beta.N>"
git push origin <X.Y.Z-beta.N>
caffeinate -d -i scripts/release-local.sh <X.Y.Z-beta.N>
```

### Stable

```bash
git tag -a <X.Y.Z> <tested-beta-commit> -m "<X.Y.Z>"
git push origin <X.Y.Z>
caffeinate -d -i scripts/release-local.sh <X.Y.Z>
```

- 채널은 태그 형식으로 정해진다: `X.Y.Z` stable, `-beta.N` beta, `-alpha.N` alpha.
- 스크립트는 태그 커밋이 GitHub 전체 검사(`.github/workflows/full-checks.yml`)를 통과한 것을 확인한 뒤에만 배포한다. 채널과 상관없이, `--publish-only`에서도 확인한다. 통과한 실행이 있으면 진행하고, 진행 중이면 기다리고, 없거나 취소됐으면 태그에서 새로 실행해 기다리고, 실패한 실행만 있으면 빌드 전에 멈춘다. main에 올라간 커밋은 보통 이미 검사가 돌았거나 도는 중이다. 처음부터 돌면 40분쯤 걸리며 빌드와 나란히 돈다.
- 스크립트는 게이트(stable은 UI 게이트 포함)를 통과한 뒤에만 `dl.picky.day`에 올린다. GitHub Release는 만들지 않으며, `gh`는 저장소 이름 확인, 전체 검사 확인·실행·대기, `--github-ui-gate` 실행·대기에만 쓴다. `gh release create`를 따로 하지 않는다.
- 30~40분에 로컬 UI 게이트 몇 분이 더 걸리므로 에이전트는 백그라운드 bash(`bash`의 `runInBackground` 또는 `bash_async`)로 실행하고 완료 알림을 기다린다. 다른 `xcodebuild`가 돌고 있으면 끝난 뒤 실행한다.
- `git push origin <tag>`의 pre-push hook이 실패하면 로그를 확인한다. **`--no-verify` 사용 금지.**
- 필요한 로컬 입력(레포 밖): `~/.config/picky/release.env`(서명 identity, 팀, notarytool 키체인 프로필 `picky-notary`, Slack 토큰·채널), `~/.config/picky/r2-release-credentials.env`, 키체인의 Developer ID 인증서와 Sparkle EdDSA 키(계정 `ed25519`). 처음 실행하면 `sign_update`의 키체인 접근 허용 창이 뜰 수 있다.
- 태그 소스는 전용 worktree(`~/Library/Caches/Picky/release-worktree`, `PICKY_RELEASE_WORKTREE`로 변경)에서 빌드한다. 작업 중인 체크아웃은 건드리지 않는다. 버전 정책 헬퍼는 현재 체크아웃의 것을 쓴다.

### 실패했을 때

- 전체 검사 미확인(`GitHub's full checks are not confirmed`): 배포하지 않고 멈춘다. 바로 위의 `full checks:` 줄이 이유를 말한다. 스크립트는 실패한 실행을 다시 돌리지 않는다.
  - `failed on <sha>`: 출력의 실행 주소에서 실패한 검사를 본다.
  - 태그 소스의 결함이면 고친 뒤 다음 버전으로 다시 낸다.
  - 러너를 배정받지 못해 시작도 못 한 작업은 `full-checks-rerun.yml`이 한 실행당 두 번까지 자동으로 다시 돌린다. 릴리즈 스크립트는 이 경우를 알아보고(`gave no runner to ...`) 멈추지 않고 최대 10분 동안 다시 시작되기를 기다린 뒤, 그 실행의 결과를 따른다. 직접 `gh run rerun`을 하지 않는다.
  - 같은 실행에 실제로 실패한 작업이 함께 있으면 기다리지 않고 `failed on`으로 바로 멈춘다. 다시 돌려도 결과가 바뀌지 않기 때문이다.
  - 10분 안에 다시 시작되지 않았거나(`got no runner and was not started again`) 자동 재실행을 두 번 다 쓴 경우(`got no runner in 3 attempts`)에만 출력된 `gh run rerun` 명령으로 직접 돌리고, 같은 명령을 다시 실행한다. 빌드가 끝난 뒤였다면 `--publish-only`로 이어 간다.
  - 그 밖에 코드와 무관한 실패면 `gh run rerun <run-id> --failed`로 실패한 작업만 다시 돌리고 같은 명령을 다시 실행한다. 스크립트가 그 실행을 기다린다. 빌드가 끝난 뒤였다면 `--publish-only`로 이어 간다.
  - 실행이 취소로만 끝났다면 스크립트가 태그에서 한 번 새로 시작한다. 이번 릴리즈가 시작한 실행까지 취소되면 멈춘다(`was cancelled`). 같은 명령을 다시 실행하면 새로 시작한다.
  - `could not ask GitHub`: 검사 결과가 아니라 조회가 실패한 것이다. 기다리는 중의 조회 실패는 다음 주기에 다시 묻고, 10분 내내 실패할 때만 멈춘다. `gh auth status`와 네트워크를 확인하고 `--publish-only`로 이어 간다.
  - `full-checks.yml`이 생기기 전(#187 이전)의 커밋을 가리키는 태그는 이 방법으로 검사할 수 없어 배포되지 않는다.
- 빌드·노타라이즈 단계 실패: 원인을 고치고 같은 명령을 다시 실행한다. 아무것도 배포되지 않았다.
  - `No Keychain password item found for profile: picky-notary`: 실행 중에 화면이 잠기면 `notarytool`이 로그인 키체인의 프로필을 읽지 못해 이렇게 실패한다(2026-12-06). 잠금을 푼 뒤 `xcrun notarytool history --keychain-profile picky-notary`가 기록을 보여 주면 같은 명령을 다시 실행한다. 릴리즈는 `caffeinate -d -i scripts/release-local.sh ...`로 실행해 화면이 꺼지거나 잠기지 않게 한다.
- 패키지 agentd 점검 실패(`the packaged agentd failed its background job and subagent check`): 빌드 직후, DMG를 만들기 전에 멈춘다. `scripts/verify-packaged-async-runtime.mjs`가 앱 안의 agentd를 번들 Node로 띄워 백그라운드 bash와 subagent를 실제로 돌려 본 결과다. `build/package/async-runtime-check.log`와 `async-runtime-evidence/`의 `compiled-*-failure.json`(데몬 출력 포함)으로 원인을 찾는다. 태그 소스의 결함이면 고친 뒤 다음 버전으로 다시 낸다. 건너뛰는 옵션은 없다.
- UI 게이트 실패: 배포하지 않고 멈춘다. 측정 불가도 실패다. 원인을 고친 뒤 다음 버전으로 다시 낸다.
- 설치 게이트 실패(`the update did not install over the previous build`): 배포하지 않고 멈춘다. `scripts/sparkle-install-smoke.py`가 같은 채널에 게시된 직전 build 앱에 새 update zip을 Sparkle 자체 업데이터로 설치해 본 결과다. 출력의 Sparkle 오류(예: `error 4005`)로 원인을 찾아 고친 뒤 다시 빌드한다. 건너뛰는 옵션은 없다.
- 배포 점검 실패(`the distribution check failed`): 이미 게시된 상태다. `scripts/check-distribution-health.py`의 `FAIL` 줄을 보고 고치거나 `runbook/rollback.md`로 회수한다. Slack 알림은 나가지 않는다.
- 배포 단계 중간 실패: 빌드 산출물은 worktree에 남아 있다. 통과한 게이트를 재사용해 배포만 다시 한다. R2 업로드는 같은 키를 덮어쓰고, appcast는 같은 build·채널 항목 교체라 재실행해도 중복되지 않는다.

  ```bash
  scripts/release-local.sh <tag> --publish-only --local-ui-gate ~/Library/Logs/picky-vm-ui-gate-<tag>.log
  scripts/release-local.sh <tag> --publish-only --ui-gate-run <run-id>   # GitHub로 돌린 경우
  ```

- 빌드 경로만 점검: `scripts/release-local.sh <기존 태그> --build-only` (전체 검사 확인·게이트·배포·Slack 없음).

### UI 게이트 실패 조사

로컬 VM 게이트가 실패하면 로그 디렉터리(`build/vm-ui-gate/<시각>/`, 정책 체크아웃 기준)의 계약별 로그를 본다. 한 계약만 다시 돌리고 VM을 남겨 조사할 수 있다.

```bash
scripts/vm-ui-gate/run.sh --source ~/Library/Caches/Picky/release-worktree --only 'Suite/test()' --keep-vm
```

VM 환경 문제가 의심되면 사용자에게 알리고, 사용자가 요청할 때만 `--github-ui-gate`로 GitHub에서 확인한다. 개발자 데스크톱에서 UI 계약을 대신 돌리지 않는다.

## 5. 배포 완료 확인

스크립트가 exit 0으로 끝나고 마지막에 `Released <tag>`를 출력해야 한다. 그 사이 다음이 모두 끝난 것이다.

- stable이면 WindowServer UI-effect gate 성공: 기본은 로컬 VM, 요청 시 GitHub-hosted `isolated-ui-tests.yml` (측정 불가는 실패이며, 오프스크린 검증으로 대체하지 않음). beta·alpha는 생략
- 태그 커밋의 GitHub 전체 검사(`full-checks.yml`: 가드, agentd 타입 검사·린트·테스트, 웹 화면 검사, SwiftLint, Swift 오프스크린 테스트) 통과
- 릴리즈 헬퍼 테스트 통과
- 패키지된 agentd에서 백그라운드 bash와 subagent가 끝까지 돌고, subagent 사용량이 Pickle 세션에 기록됨(패키지 agentd 점검)
- Developer ID 서명 및 Apple notarization 성공
- 같은 채널의 직전 게시 build 앱에 새 update zip이 Sparkle로 실제 설치됨(설치 게이트, 게시 전)
- DMG와 Sparkle update zip을 R2(`dl.picky.day/releases/<tag>/`)에 업로드
- `https://dl.picky.day/appcast.xml`에 beta/stable 채널 등록. 공개 URL에서 새 build를 다시 읽어 확인한다.
- stable이면 `https://dl.picky.day`의 `Picky.dmg`·`latest.json` 갱신
- 게시 후 배포 점검 통과: R2 피드, 채널별 최신 zip(크기와 구조), `latest.json`, `Picky.dmg`, `picky.day` 리다이렉트
- Slack 알림에 DMG 주소, build number, Git SHA, SHA256, notary submission ID, UI 게이트 결과 기록

```bash
curl -fsSL https://dl.picky.day/appcast.xml | grep -c "<sparkle:version>"
curl -fsSI "https://dl.picky.day/releases/<tag>/<dmg 파일명>" | head -1
```

실패한 릴리즈를 성공한 배포로 보고하지 않는다.

## 5.1 사이트 배포 (stable만)

릴리즈 스크립트는 `dl.picky.day`의 파일만 갱신하고 picky.day 사이트는 다시 배포하지 않는다. 사이트의 매뉴얼·가이드·개인정보 처리 안내는 `docs/user-manual.md`, `Picky/Resources/hub-guides.json`과 가이드 미디어, `picky-day/` 원문에서 빌드할 때 만들어지므로, 배포하지 않으면 사이트가 새 앱과 다른 화면과 경로를 안내한다.

- **stable**: 5절 확인이 모두 통과한 뒤에 사이트를 배포한다. 릴리즈 요청이 이 배포의 승인이다.
  1. [runbook/picky-day.md](picky-day.md) 3.3절대로 `picky-day/src/content/docs/changelog/<version>.md`를 만든다.
  2. 같은 런북 2절의 빌드·점검(`pnpm typecheck`, `pnpm exec astro build`, `pnpm check`)과 운영 배포(`pnpm run deploy`, 이어서 도는 `check:distribution`)를 거친다.
  3. 5절의 배포 후 확인을 하고 changelog 파일을 커밋한다.
- **beta·alpha**: 사이트를 배포하지 않는다. 사이트는 stable과 맞춘다.

사이트 배포가 실패해도 앱 릴리즈는 이미 게시된 상태다. 릴리즈를 되돌리지 말고, 실패한 단계와 사이트가 아직 이전 내용이라는 점을 보고한다.

## 6. 보고

DMG 주소(`https://dl.picky.day/releases/<tag>/<dmg>`, 스크립트 마지막 줄), 채널, 버전/build, UI 게이트 run 결과와 주요 노트를 짧게 보고한다. stable이면 사이트 배포 결과(changelog 페이지 URL, `check:distribution` 결과)도 함께 보고한다.

---

## 참고: Sparkle 자동 업데이트 릴리즈 인프라

정식 채널(stable/beta) 릴리즈는 `scripts/release-local.sh`가 notarize + Sparkle appcast 갱신까지 처리한다. 전체 설계는 `docs/auto-update.md` 참고.

- **appcast는 R2 하나**: 설치된 앱은 R2 피드 `https://dl.picky.day/appcast.xml`(버킷 `picky-releases`)만 읽고, 스크립트도 이것만 갱신한다. GitHub `auto-update` 릴리즈의 `appcast.xml`은 0.17.0 이전 빌드가 읽던 옛 피드로, 더는 갱신하지 않는다. 그 빌드들을 dl.picky.day 빌드로 넘기는 고정 피드이므로 `auto-update` 태그/릴리즈와 그 `appcast.xml`은 지우지 않는다. 전환 기록은 `docs/private-distribution-migration.md`를 따른다.
- **R2 배포**: `scripts/publish-r2-release.sh`가 dmg·update zip·R2 appcast(stable이면 `Picky.dmg`, `latest.json`까지)를 올리고 공개 URL에 새 build가 보이는지 확인한다.
- **UI 게이트**: stable 릴리즈에서 스크립트가 빌드 뒤 `scripts/vm-ui-gate/run.sh --source <worktree>`를 돌린다. 게스트 스크립트와 검사는 현재 체크아웃의 것을 쓴다. `--github-ui-gate`면 `.github/workflows/isolated-ui-tests.yml`(수동 실행 전용)을 `gh workflow run ... -f ref=<tag>`로 띄우고 기본 브랜치의 정책 스크립트로 태그 소스를 검사한다. beta·alpha는 게이트 옵션을 줄 때만 기다린다. self-hosted runner나 로컬 데스크톱에서 대신 돌리지 않는다(`docs/test-desktop-isolation.md`).
- **전체 검사**: 가드, agentd lint·typecheck·테스트, 웹 화면 검사, SwiftLint, Swift 오프스크린 테스트는 `.github/workflows/full-checks.yml`이 main에 push된 커밋마다 GitHub에서 돌린다. 릴리즈 스크립트는 `scripts/release-full-checks.py`로 태그 커밋의 실행 결과를 확인하고, 통과하지 않은 커밋은 배포하지 않는다. agentd typecheck와 테스트를 태그 소스에서 다시 돌리던 단계는 없앴다. 릴리즈 헬퍼 테스트는 스크립트가 계속 돌린다. push 때 `scripts/pre-push-checks.sh`는 가드·타입 검사·린트와, 나가는 커밋이 영향을 주는 테스트만 돌린다. 태그 push는 새 커밋이 없으면 테스트를 고르지 않으므로, 릴리즈의 테스트 근거는 이 전체 검사다.
- **새 태그 검증**: stable=`X.Y.Z`, beta=`X.Y.Z-beta.N`, alpha=`X.Y.Z-alpha.N`. 숫자형 beta나 `*-stable` 같은 legacy 태그 재실행은 로컬 스크립트가 지원하지 않는다.
- **동작**: 전체 검사 확인(없으면 실행) → 태그 checkout → 릴리즈 헬퍼 테스트 → build → 중첩 Mach-O 재서명 → 패키지 agentd 점검(`scripts/verify-packaged-async-runtime.mjs`) → DMG notarize/staple → Sparkle update zip(`scripts/sparkle-update-zip.py`, 구조 검사) + `sign_update` → 설치 게이트(`scripts/sparkle-install-smoke.py`) → 전체 검사 통과 대기 → (UI 게이트: 로컬 VM 실행 또는 GitHub run 대기) → R2(`scripts/publish-r2-release.sh`) → 배포 점검(`scripts/check-distribution-health.py`) → Slack.
- **패키지 agentd 점검**: 소스 테스트는 provider를 직접 불러오지만, 앱은 잠금 파일로 설치한 provider를 별도 로더로 합쳐 싣는다. 이 경로는 패키지에서만 돈다. 0.23.15는 다른 검사를 모두 통과하고도 subagent 사용량을 기록하지 못했다(합성 로더가 Pi 1.8.0의 `appendUsage`를 provider에 넘기지 않음). 점검은 실행 중인 Picky와 무관하게 임시 폴더에서 약 30초 돈다. 손으로 돌릴 때는 `node scripts/verify-packaged-async-runtime.mjs <Picky.app>`.
- **설치 게이트**: Sparkle 바이너리 배포본에는 명령줄 업데이터가 없어서, 앱의 `Package.resolved`에 고정된 Sparkle 태그(커밋까지 확인)로 `sparkle-cli`를 한 번 빌드해 `~/Library/Caches/Picky/sparkle-cli/<버전>/`에 캐시한다. 기준 앱은 `https://dl.picky.day/appcast.xml`에서 같은 채널의, 새 build보다 낮은 최신 항목이다. 임시 폴더의 앱 사본만 바꾸고, Sparkle이 남기는 `SULastCheckTime`은 원래 값으로 되돌린다.
- **동시 실행 금지**: 스크립트가 `$TMPDIR/picky-release-local.lock`으로 막는다. appcast는 통째로 읽고 다시 쓰므로 두 릴리즈가 겹치면 한쪽 항목이 사라진다.
- **롤백·회수**: 문제 릴리즈의 appcast 항목 제거와 핫픽스 절차는 `runbook/rollback.md`를 따른다.
- **alpha 채널은 Sparkle 비활성**: `Picky/Updates/PickyUpdaterController.swift`가 `releaseChannel == "alpha"`면 `SPUUpdater` 시작 자체를 안 함(sideload 전용). 채널 값은 `AppBundleConfiguration.swift`가 읽는다.
- **서명 키**: public 키는 `Picky/Info.plist#SUPublicEDKey`, private 키 정본은 릴리즈 Mac의 login Keychain(계정 `ed25519`)이다. `PICKY_SPARKLE_ED_PRIVATE_KEY`는 옛 CI에 저장했던 사본이며 현재 파이프라인의 입력이나 검증된 복구 수단으로 간주하지 않는다. 평소 진단에서 키 파일을 만들거나 새 키를 생성하지 않는다. 확인·이전 절차는 `docs/auto-update.md`를 따른다.
