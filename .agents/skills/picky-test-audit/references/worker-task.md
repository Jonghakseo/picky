# 3단계: 승인 항목 적용 (worker)

subagent task 문자열에서 적용할 verdict 파일 목록과 xcodebuild 실행 여부를 받는다. 저장소 루트가 cwd다.

verdict의 "승인"과 "파일 통째 삭제 승인" 항목만 그대로 적용한다. 추가로 판단하거나 다시 검수하지 않는다. "기각" 항목은 건드리지 않는다.

## 규칙

- 줄 번호는 참고만 한다. 이전 삭제로 줄이 밀렸을 수 있으므로 테스트 이름으로 위치를 찾는다. 지우는 범위는 그 케이스 블록 전체와 바로 위에 붙은 설명 주석이다.
- verdict의 "정리 필요"에 적힌 조치(고아 helper/import/fixture 제거, 이름 변경, 호출부 수정, 프로젝트 변경)를 함께 적용한다.
- 삭제 때문에 쓰이지 않게 된 private helper, import, 비어 버린 `// MARK:` 헤더, 홀로 남은 `@Test` 어트리뷰트도 정리한다. 지우기 전에 `rg`로 다른 곳에서 쓰이는지 확인한다.
- 다른 테스트와 프로덕션 코드는 수정하지 않는다. 이번 작업과 무관한 변경은 그대로 둔다.
- git add, commit, stash, reset을 하지 않는다.
- Xcode 프로젝트는 folder-synchronized group을 쓴다. 그래서 Swift 파일을 지울 때는 pbxproj를 고치지 않는다. 타깃을 통째로 제거할 때는 verdict에 적힌 객체 ID를 모두 지운다. 지운 뒤 같은 ID를 `grep`해서 결과가 0건인지 확인한다.

## 검증

- 수정한 agentd 테스트 파일만 실행한다: `pnpm --dir agentd exec vitest run <files>`
- 수정한 Python 테스트만 실행한다: `python3 -m unittest <file>`
- 스크립트나 프로젝트를 건드렸다면 관련 가드를 실행한다: `node scripts/check-architecture-rules.js`, `python3 scripts/check-test-environment-isolation.py`
- task가 xcodebuild를 허용한 경우에만 Swift를 검증한다.
  1. 먼저 `ps -axo command | grep -v grep | grep xcodebuild`로 공유 DerivedData를 쓰는 다른 작업이 없는지 확인한다.
  2. 다음 명령을 실행한다. 종료 상태는 `PIPESTATUS`나 별도 변수로 보존한다(`AGENTS.md`의 tee 패턴).

     ```bash
     DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" build-for-testing
     ```

  3. `xcodebuild test`는 실행하지 않는다.
- task가 xcodebuild를 금지한 경우에는 Swift 파일의 괄호 균형과 남은 참조를 `rg`로 확인한다.

마지막 응답에 다음을 적는다.

- 적용한 항목: 파일, 테스트 이름, 처리 방식(삭제 또는 이름 변경)
- 함께 정리한 helper, import, 프로젝트 객체
- 실행한 검증 명령과 정확한 결과
