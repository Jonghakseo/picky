---
name: create-pr
description: Picky 저장소의 작업을 브랜치로 올려 GitHub PR을 만들거나, 열린 PR을 갱신해 달라는 요청에 사용한다.
---

# Create PR

로컬에 커밋한 작업을 브랜치로 옮겨 push하고, 저장소 템플릿에 맞춘 한국어 PR을 연다. 사용자의 PR 요청이 그 브랜치의 push와 PR 생성에 대한 허락이다. 병합, main push, 태그, 릴리즈는 이 스킬에 들어 있지 않다. 사용자가 따로 요청할 때만 한다.

이 저장소에서 알아 둘 것:

- PR은 스쿼시 병합된다. PR 제목이 main 커밋의 헤더가 된다(`<제목> (#N)`).
- 병합되면 원격 브랜치는 GitHub가 자동으로 지운다.
- draft가 아닌 PR은 열리자마자 AI 코드 리뷰(`.github/workflows/code-review.yml`)를 한 번 받는다. push만으로는 다시 돌지 않는다.
- push할 때 pre-push 훅이 `scripts/pre-push-checks.sh`(agentd 테스트, Swift 테스트 등)를 돌린다. 수십 분 걸린다.

## 1. 상태 확인

```bash
gh auth status
git fetch origin
git status --short --branch
git log --oneline origin/main..HEAD
gh pr view --json number,url,state,isDraft 2>/dev/null   # 지금 브랜치에 열린 PR
```

- `gh auth status`가 실패하면 멈추고 `gh auth login`을 안내한다.
- 이번 작업에서 커밋하지 않은 변경이 있으면 `picky-commit` 스킬대로 먼저 커밋한다. 다른 세션의 변경이나 이번 작업과 무관한 변경은 커밋하지 않는다. 브랜치를 바꿔도 파일은 작업 트리에 그대로 남는다.
- `origin/main..HEAD`가 비어 있으면 올릴 커밋이 없다고 알리고 멈춘다.
- 커밋들이 한 주제면 모두 넣는다. 서로 다른 주제가 섞여 있으면, 이번 PR에 넣을 커밋을 `ask_user_question`으로 한 번 묻는다.
- 지금 브랜치에 열린 PR이 있으면 5절로 간다.

## 2. 브랜치로 옮기기

main이 아닌 브랜치에서 작업하고 있었다면(예: 자기 worktree) 브랜치를 새로 만들지 않는다. 그 브랜치를 그대로 3절에서 push한다.

브랜치 이름은 `<type>/<영어-kebab-요약>`이다(예: `fix/vault-edit-modal-layout`, `ci/artifact-storage-quota`). `git ls-remote --heads origin <이름>`으로 원격에 같은 이름이 없는지 확인한다.

### main에 쌓인 커밋을 모두 넣을 때 (기본)

```bash
BRANCH=fix/short-english-slug
git switch -c "$BRANCH"            # 지금 커밋에서 브랜치를 만든다. 파일과 커밋되지 않은 변경은 그대로다
git branch -f main origin/main     # 로컬 main을 원격과 맞춘다. 커밋은 $BRANCH에 남아 있다
```

- 이 뒤로 작업 트리는 `$BRANCH`에 있다. 리뷰 반영 커밋도 여기에 쌓인다.
- 같은 작업 트리에서 다른 세션이 main에 커밋하고 있을 수 있으면(사용자가 그렇다고 했거나, 이번 세션이 만들지 않은 최근 커밋이 섞여 있음) 브랜치를 바꾸기 전에 사용자에게 알린다. 그 세션의 다음 커밋이 PR 브랜치로 들어간다.

### 일부 커밋만 넣을 때

작업 트리와 로컬 main은 건드리지 않고, 임시 worktree에서 브랜치를 만든다.

```bash
WT="$(mktemp -d /private/tmp/picky-pr.XXXXXX)"
git worktree add -b "$BRANCH" "$WT" origin/main
git -C "$WT" cherry-pick <커밋>...
# 3절의 push를 "$WT"에서 실행한 뒤
git worktree remove "$WT"
```

- push 전에 `$WT`에 의존성이 없으면 pre-push 훅이 실패한다. `picky-commit` 스킬의 "임시 worktree에서 커밋할 때"처럼 primary worktree의 `node_modules`와 `agentd/node_modules`를 연결하고, push 뒤 링크를 지운다.
- 로컬 main에는 그 커밋들이 남는다. 스쿼시 병합 뒤에는 저절로 정리되지 않는다고 보고에 적는다.

### origin/main이 앞서 있을 때

`git merge-base --is-ancestor origin/main HEAD`가 실패하면 브랜치를 `git rebase origin/main`으로 올린다. 아직 push하지 않은 커밋이라 다시 써도 된다. 충돌이 나면 `git rebase --abort`로 되돌리고 충돌한 파일을 사용자에게 알린다.

## 3. push

```bash
git push -u origin "$BRANCH"
```

- 훅이 오래 걸리므로 `bash`의 `runInBackground`로 실행하고 완료 결과를 기다린다.
- `--no-verify`는 쓰지 않는다. 사용자가 명시적으로 요청한 경우만 예외다.
- 훅이 실패하면 출력을 읽는다. 이번 변경 때문이면 고쳐서 새 커밋으로 만들고(`picky-commit`) 다시 push한다. 이번 변경과 무관해 보이면 멈추고, 실패한 검사와 그렇게 판단한 근거를 사용자에게 알린다.

## 4. PR 쓰기와 열기

### 제목

`<type>: <한국어 한 줄>`

- type은 영어 소문자 그대로 쓴다(`feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `style`, `build`, `ci`, `chore`, `revert`). 릴리즈 버전 규칙(`runbook/release.md` 2절)이 main 커밋 헤더에서 `feat:`를 찾기 때문이다. 넣은 커밋 중 하나라도 `feat`이면 제목도 `feat`로 한다.
- 한 줄은 사용자나 운영자 입장에서 무엇이 달라지는지 쓴다. 마침표는 붙이지 않는다. 뒤에 `(#N)`이 붙으므로 90자 안쪽으로 쓴다.

### 본문

`.github/PULL_REQUEST_TEMPLATE.md`를 매번 새로 읽고 그 구조와 작성 규칙(맨 위 주석)을 그대로 따른다. 한국어로 쓴다.

- 섹션 제목과 순서는 바꾸지 않는다. 템플릿에 없는 섹션을 더하지 않는다. AI 리뷰가 제목으로 내용을 찾는다.
- 필수 섹션은 "한 줄 요약", "왜 필요한가요?", "어떻게 확인했나요?"다. 나머지는 해당할 때만 쓰고, 해당하지 않으면 섹션째 지운다. 템플릿의 HTML 주석은 남기지 않는다.
- 커밋 메시지의 Origin, Change, Validation 문단과 이번 대화의 요청과 결정, 연결된 이슈를 재료로 쓴다. 영어 커밋 메시지는 한국어로 옮긴다. diff를 다시 나열하지 말고 이유, 결정, 확인한 방법을 쓴다.
- 기획·운영 담당자도 읽을 수 있게 쉬운 말로 쓴다. 코드 이름은 꼭 필요할 때만 설명과 함께 적는다.
- "실행한 검증"에는 이번 세션에서 실제로 실행하고 결과를 본 명령만 쓴다. 명령과 결과(통과 수, 실패 여부)를 함께 적는다. 3절의 pre-push 통과도 여기에 들어간다. 커밋 메시지나 계획에만 있는 검증, 빌드만 한 것을 테스트한 것처럼 쓰지 않는다. 돌리지 못했거나 일부만 확인한 것은 "확인하지 못한 것"에 쓴다.
- "무엇이 잘못될 수 있나요?"는 데이터, 인증·권한, 배포 파이프라인, 외부 API 연동을 건드릴 때만 쓴다.
- "화면"은 아래 "화면 스크린샷" 절대로 쓴다. UI가 바뀐 PR에서는 이 섹션을 지우지 않는다.
- "AI 사용 맥락"은 이번 세션의 사용자 대화를 축약해 쓴다. compaction으로 앞부분이 잘렸으면 `session_recall`(`role: "user"`)로 사용자 메시지를 다시 찾는다.
  - 도구와 모델: 이번 작업에 쓴 하네스와 모델.
  - 사람이 정한 것: 사용자가 직접 정한 범위, 방향, 받아들인 트레이드오프. 질문에 대한 답도 포함한다.
  - AI가 제안해 받아들인 것: 에이전트가 제안하고 사용자가 받아들였거나 반대하지 않은 구조와 방식.
  - 방향을 바꾼 지시: 작업 방향을 바꾼 사용자 지시만 순서대로 한 줄씩 요약한다. 프롬프트를 그대로 옮기지 않는다.
  - 대화에서 확인되지 않는 내용은 지어내지 않는다. 비밀값, 개인 정보, 다른 작업 이야기는 넣지 않는다. 해당 내용이 없는 항목은 지운다.

### 화면 스크린샷

넣은 커밋이 사용자에게 보이는 화면(SwiftUI/AppKit 뷰, 레이아웃, 색, 문구가 보이는 자리, 상태 표시)을 바꿨으면, 스크린샷을 렌더해서 "화면" 섹션에 반드시 이미지로 넣는다. "렌더 명령으로 다시 만들 수 있다"는 안내나 로컬 경로만 적고 끝내지 않는다. 화면이 바뀌지 않은 PR(백엔드, 프로토콜, 문서, 테스트만)이면 섹션을 지운다.

1. 렌더한다. 앱을 띄우거나 데스크톱을 캡처하지 않고 production 뷰를 offscreen으로 렌더한다.
   - 바뀐 화면을 담은 갤러리가 있으면 `./scripts/render-ui-gallery.sh <target>`을 쓴다. 대상 목록과 한계는 `docs/render-gallery.md`에 있다.
   - 맞는 장면이 없으면 `runbook/swift-ui-mockup.md`대로 production 컴포넌트로 장면을 만든다. 갤러리 전용 흉내 뷰로 대신하지 않는다.
   - 기존 화면을 바꿨으면 전후를 함께 넣는다. 작업 중에 따로 보관해 둔 수정 전 렌더가 없으면 `origin/main` 기준 임시 worktree에서 같은 장면을 렌더한다. 다른 xcodebuild와 동시에 돌리지 않는다.
   - 바뀐 장면만 고른다. 라이트/다크가 다르게 보이는 변경이면 둘 다 넣는다.
   - 실제 사용자 데이터가 아니라 fixture로 렌더한다. 개인 프로젝트명, 경로, 계정, 대화 내용이 보이는 이미지는 올리지 않는다.
2. 올리기 전에 각 PNG를 `read`로 열어 직접 본다. 바뀐 부분이 보이는지, 잘리거나 빈 이미지가 아닌지 확인한다.
3. 올린다. `gh`에는 이미지 업로드가 없고, PNG를 PR 브랜치에 커밋하면 스쿼시 병합으로 main에 들어간다. 그래서 이미지 전용 브랜치 `pr-screenshots`에 올리고 커밋 SHA로 고정한 주소를 쓴다. 이 브랜치는 이미지만 담으므로 push에 `--no-verify`를 쓴다(3절의 `--no-verify` 금지는 코드 브랜치에 대한 규칙이다).

   ```bash
   SHOTS="$(mktemp -d /private/tmp/picky-pr-shots.XXXXXX)"
   if git ls-remote --exit-code --heads origin pr-screenshots >/dev/null; then
     git fetch origin pr-screenshots
     git worktree add --detach "$SHOTS" origin/pr-screenshots
   else
     git worktree add --detach "$SHOTS" origin/main
     git -C "$SHOTS" switch --orphan pr-screenshots
   fi
   mkdir -p "$SHOTS/$BRANCH"
   cp <렌더한 PNG>... "$SHOTS/$BRANCH/"   # 이름은 before-dark.png, after-dark.png처럼 무엇인지 알 수 있게
   git -C "$SHOTS" add "$BRANCH"
   git -C "$SHOTS" commit -m "chore: screenshots for $BRANCH" --no-verify
   git -C "$SHOTS" push --no-verify origin HEAD:pr-screenshots
   SHOT_SHA="$(git -C "$SHOTS" rev-parse HEAD)"
   git worktree remove --force "$SHOTS"
   ```

   push가 non-fast-forward로 거절되면 다른 세션이 먼저 올린 것이다. `git -C "$SHOTS" pull --rebase origin pr-screenshots` 뒤 다시 push한다.
4. 본문에 넣는다. 저장소가 비공개라 저장소 권한이 있는 사람에게만 보인다.

   ```markdown
   | 수정 전 | 수정 후 |
   | --- | --- |
   | ![수정 전, 다크](https://github.com/Jonghakseo/picky/blob/<SHOT_SHA>/<BRANCH>/before-dark.png?raw=true) | ![수정 후, 다크](https://github.com/Jonghakseo/picky/blob/<SHOT_SHA>/<BRANCH>/after-dark.png?raw=true) |
   ```

   이미지 아래에 렌더한 명령이나 장면 이름을 한 줄 적는다. 렌더가 증명하지 못하는 것(hover, 드래그, 팝오버 위치, 애니메이션)은 "확인하지 못한 것"에 쓴다.

렌더가 실패하거나 바뀐 상태를 offscreen으로 그릴 수 없으면 이미지 없이 PR을 열되, "화면" 섹션에 무엇을 시도했고 왜 못 했는지 쓰고 보고에도 적는다. 조용히 섹션을 지우지 않는다.

### 열기

사용자가 draft를 원하면 `--draft`를 붙인다. 아니면 리뷰 받을 상태로 연다.

```bash
BODY="$(mktemp /private/tmp/picky-pr-body.XXXXXX)"
# BODY 파일에 본문을 쓴다
gh pr create --base main --head "$BRANCH" --title "<제목>" --body-file "$BODY"
rm -f "$BODY"
```

## 5. 열린 PR 갱신

- 리뷰 반영은 같은 브랜치에 새 커밋으로 올리고 `git push`한다(3절과 같은 규칙). 이미 push한 커밋을 다시 쓰는 rebase와 force push는 사용자가 요청할 때만 하고, 그때도 `--force-with-lease`를 쓴다.
- 리뷰 반영 커밋이 화면을 다시 바꿨으면 4절 "화면 스크린샷"대로 다시 렌더해 올리고 "화면" 섹션의 이미지를 바꾼다.
- 결정이나 검증 내용이 바뀌었으면 본문을 고쳐 `gh pr edit <N> --body-file <파일>`로 갱신한다.
- push로는 AI 리뷰가 다시 돌지 않는다. 다시 받으려면 PR에 `/review`(처음부터는 `/review full`) 코멘트를 단다. 사용자가 요청할 때만 `gh pr comment <N> --body "/review"`를 실행한다.
- draft를 리뷰 받을 상태로 바꾸는 `gh pr ready <N>`도 사용자가 요청할 때만 실행한다.

## 6. 병합 뒤 정리 (사용자가 요청할 때)

`gh pr view <N> --json state`가 `MERGED`인지 먼저 확인한다.

```bash
git switch main && git pull --ff-only
git branch -D "$BRANCH"   # 스쿼시 병합이라 -d는 병합되지 않은 브랜치로 보고 거절한다
```

## 보고

PR 주소, 제목, 브랜치, draft 여부, pre-push 결과, 첨부한 스크린샷(또는 첨부하지 못한 이유)을 짧게 적는다. 로컬 main을 옮겼으면 그 사실과 지금 작업 트리가 어느 브랜치에 있는지도 적는다.
