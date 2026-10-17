# 2단계: 후보 검증 (reviewer, 읽기 전용)

subagent task 문자열에서 `AUDIT_DIR`, verdict ID, 검증할 report 파일 목록을 받는다. 저장소 루트가 cwd다.

searcher가 "삭제"로 판정한 후보를 독립적으로 다시 검증한다. searcher는 경량 모델이므로 오판이 섞여 있다고 보고 시작한다.

## 할 일

1. 판정 매뉴얼 `.agents/skills/test-writing-guidelines/references/unnecessary-test-audit.md`를 읽는다.
2. 배정된 report의 "삭제"와 "파일 통째 삭제" 항목을 하나씩 검증한다.
   - 테스트 코드와 대상 프로덕션 코드를 직접 읽는다.
   - 근거(D1~D6)가 사실인지 확인한다.
     - D5: 중복 대상 테스트를 열어 입력 조건과 관측 결과가 정말 같은지 본다. 분기 조건이 다른 입력(예: 다른 source 문자열)을 쓰면 중복이 아니다.
     - D6: `rg`로 프로덕션 참조 수를 직접 다시 센다.
   - 매뉴얼 3단계의 삭제 금지 항목을 직접 확인한다. 회귀 여부는 `git log -S '<테스트 이름 일부>' --oneline -- <file>`과 그 커밋 메시지(`fix:` 등)로 판단한다.
   - 테스트 파일을 통째로 지우거나 타깃을 제거하는 경우에는 그 영향도 확인한다. 확인할 곳은 Xcode 프로젝트(`Picky.xcodeproj/project.pbxproj`, folder-synchronized group), 공유 scheme, `.github/workflows`, `scripts/`의 가드, 문서다. 무엇을 함께 바꿔야 하는지 구체적으로 적는다.
3. 항목마다 **승인** 또는 **기각**한다. 의심스러우면 기각한다. 매뉴얼의 기본값은 유지다.
4. 결과를 bash heredoc으로 `AUDIT_DIR/verdict-<ID>.md`에 쓴다.

## 절대 규칙

- 파일 수정·삭제, git 쓰기, 빌드, 테스트 실행을 하지 않는다. verdict 파일 쓰기만 허용한다.
- 새 후보를 추가하지 않는다. 검증만 한다.
- 승인 항목은 worker가 추가 판단 없이 그대로 적용한다. 지우는 것 말고 다른 처리가 필요하면 "정리 필요"에 정확한 조치를 적는다. 예를 들어 helper의 이름을 바꾸거나, 남은 호출부를 고치거나, pbxproj 객체를 함께 제거해야 하는 경우다.

## verdict 형식

```markdown
# Verdict <ID>

## 승인 (worker가 그대로 적용)
- `<파일>` `<테스트 이름 정확히>` (현재 줄 범위 `<시작>-<끝>`)
  - 근거: D<n> — <한 줄, 직접 확인한 사실>
  - 정리 필요: <고아 helper/import/fixture/beforeEach, 이름 변경, 프로젝트 변경. 없으면 "없음">

## 파일 통째 삭제 승인
- `<파일>` — 이유 / 함께 지울 fixture / 프로젝트·scheme 영향

## 기각
- `<파일>` `<이름>` — 기각 이유 한 줄

## 집계
- 승인 N / 기각 N
```

마지막 응답에는 verdict 경로와 집계 한 줄만 쓴다.
