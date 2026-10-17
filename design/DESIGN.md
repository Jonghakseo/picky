---
title: Picky Design System
version: 0.1.0-draft
status: draft
last_updated: 2026-10-05
---

# Picky Design System

Picky는 보고 있는 화면에서 바로 묻는 Mac 앱이다. 사용자는 궁금한 곳을 표시하고 말이나 글로 물어보며, 화면 옆에서 답을 읽는다. 오래 걸리는 일은 따로 맡기고 자기 일을 이어간다. UI는 필요한 확인과 다음 행동을 보여주며 작업 실행은 Pi 런타임이 담당한다.

선택 기능인 폰 PWA는 같은 로컬 작업을 원격으로 확인하고 조작하는 화면이다. 실행 위치와 대화의 의미는 그대로 두고, 사용자가 접근하는 화면을 확장한다.

이 문서는 Picky 디자인 시스템의 단일 진입점이자 최상위 제품 디자인 기준이다. 외부 레퍼런스의 외형을 복제하지 않고, Picky의 제품 목적과 각 화면이 실행되는 플랫폼의 관습에 맞게 원칙을 해석한다.

## 1. Product promise

Picky의 약속은 보던 화면에서 일을 맡기고 하던 일로 돌아가게 하는 것이다. 사용자는 설명을 덜 하고 기다림을 줄이며, 필요할 때 진행 상황과 결과를 확인하고 이어서 지시하거나 멈출 수 있어야 한다.

UI/UX의 대원칙은 **사용자의 인지부하를 최소화하는 것**이다. 화면마다 지금 필요한 정보와 행동만 남기며, 내부 상태를 사용자가 해석하게 만들지 않는다. 구체적인 판단은 [PRINCIPLES.md](./PRINCIPLES.md)를 따른다.

Picky의 UI는 사용자가 다음 질문에 빠르게 답할 수 있게 해야 한다.

1. 지금 어떤 Pickle이 실행 중인가?
2. 어떤 Pickle이 입력이나 확인을 기다리는가?
3. 방금 무엇이 완료되거나 실패했는가?
4. 내가 지금 할 수 있는 가장 중요한 행동은 무엇인가?
5. 필요할 때 세부 로그, 도구 활동, 결과물에 어떻게 접근하는가?

UI chrome은 이 정보와 행동보다 앞에 나서지 않는다.

## 2. Design thesis

> **Activity first. Quiet chrome. Explicit state. Native behavior.**

- **Activity first:** 제품 사진이 아니라 대화, 작업 상태, 도구 활동, 결과물이 주인공이다.
- **Quiet chrome:** 장식보다 내용과 상태의 대비로 위계를 만든다.
- **Explicit state:** 색상만으로 상태를 표현하지 않고 아이콘, 문구, 위치를 함께 사용한다.
- **Native behavior:** Mac에서는 macOS의 키보드·포인터·창 관습을, 폰에서는 브라우저와 터치 입력 관습을 존중한다.
- **Local confidence:** 로컬 실행과 장기 세션의 지속성, 복구 가능성, 사용자 통제감을 시각적으로 지지한다.

## 3. Sources of truth

디자인 결정이 충돌할 때 다음 순서를 따른다.

1. 사용자 안전, 접근성, Picky의 제품 불변 조건
2. 대상 플랫폼의 접근성·입력 관습과 시스템 동작. Mac에서는 Apple macOS Human Interface Guidelines를 따른다.
3. 이 문서와 [PRINCIPLES.md](./PRINCIPLES.md)
4. [TOKENS.md](./TOKENS.md), [COMPONENTS.md](./COMPONENTS.md), 제품 문구의 [UX_WRITING.md](./UX_WRITING.md)
5. 외부 시각 레퍼런스

`references/`의 문서는 영감과 비교 자료이며 Picky의 규범이 아니다.

## 4. Non-negotiable product invariants

- 여러 Pickle의 상태를 동시에 구분할 수 있어야 한다.
- `running`, `waiting`, `completed`, `failed`, `blocked`, `queued`가 명확히 구분돼야 한다.
- follow-up, abort, rewind, archive 같은 세션 제어가 예측 가능해야 한다.
- 도구 활동·로그·결과물은 관련 세션에서 접근할 수 있어야 하며, 확인 요청은 사용자가 대응할 수 있는 곳에 보여야 한다.
- light/dark appearance와 키보드 중심 조작을 지원해야 한다.
- 안전에 필요한 상태와 확인 절차는 유지한다. 화면 목적과 무관한 진행 정보와 내부 기술 상태는 기본 화면에 노출하지 않는다.
- 시각 변경이 HUD 성능, 레이아웃 안정성, 텍스트 입력을 악화시키면 안 된다.

### Mac과 폰의 일관성

대화, 작업 상태, 질문, 전송·중단의 의미와 주요 용어는 두 화면에서 유지한다. 같은 상태를 다른 의미나 색으로 표현하지 않는다. 일관성은 모든 화면과 컨트롤을 그대로 복제한다는 뜻이 아니다. Mac의 hover·키보드 중심 조작은 폰에서 발견 가능한 터치 조작으로 바꾸고, 화면 캡처·터미널 등 Mac 전용 기능의 경계를 유지한다.

구체적인 화면 대응은 [원격 PWA 설계](../docs/remote-pwa-plan.md)를 따른다.

## 5. System overview

### Color

- 하나의 **Picky Action Blue**가 링크, 선택, 주요 액션을 담당한다.
- 상태색은 액션색과 별도 의미 체계로 유지한다.
- 배경과 표면은 중립색 계층으로 구성한다.
- 시스템 semantic color와 appearance 적응을 우선한다.

자세한 규칙: [TOKENS.md — Color](./TOKENS.md#color)

### Typography

- 시스템 폰트를 사용한다.
- 기본 읽기 텍스트는 regular, 강조는 semibold를 우선한다.
- monospace는 명령, 경로, 시간, 로그, 구조화된 상태에 한정한다.
- 웹 마케팅용 대형 타이포 스케일을 HUD에 가져오지 않는다.

자세한 규칙: [TOKENS.md — Typography](./TOKENS.md#typography)

### Spacing and density

- 4pt 기반 간격 체계를 사용한다.
- 장기 작업을 다루는 HUD 특성상 정보 밀도는 유지하되, 의미 단위 사이에는 충분한 호흡을 둔다.
- 공간 부족을 작은 글자로 해결하기 전에 정보 우선순위와 progressive disclosure를 검토한다.

### Shape

- compact control, standard control, surface, panel, pill/circle의 제한된 문법을 사용한다.
- 같은 역할의 요소는 같은 radius를 사용한다.
- pill은 액션, 선택, 짧은 상태 표현에만 사용한다.

### Material and elevation

- material은 Dock, detached panel, transient overlay처럼 실제로 떠 있는 계층을 구분할 때 사용한다.
- shadow는 실제 부유 계층과 drag preview에만 사용한다.
- 버튼, 텍스트, 일반 카드에 장식용 glow를 사용하지 않는다.
- 작은 상태 aura는 Dock 상태 표시처럼 의미가 명확한 제한된 경우만 허용한다.

### Motion

- motion은 상태 변화, 공간 관계, 직접 조작의 결과를 설명해야 한다.
- hover는 빠르고 절제되게, press는 즉시 반응하게 만든다.
- 장식적인 반복 pulse나 breathing animation은 기본적으로 사용하지 않는다.
- Reduce Motion 환경에서도 의미가 유지돼야 한다.

## 6. Documentation map

| 문서 | 역할 |
|---|---|
| [DESIGN.md](./DESIGN.md) | 최상위 제품 디자인 기준과 문서 인덱스 |
| [PRINCIPLES.md](./PRINCIPLES.md) | 디자인 판단 원칙과 금지 규칙 |
| [TOKENS.md](./TOKENS.md) | 색상, 타이포, 간격, 형태, 재질, 모션 토큰 |
| [COMPONENTS.md](./COMPONENTS.md) | 컴포넌트 분류, 상태 계약, 구현 인벤토리 |
| [AUDIT.md](./AUDIT.md) | 전체 UI 감사 기준, 우선순위, 기록 양식 |
| [references/DESIGN-apple.md](./references/DESIGN-apple.md) | Apple 웹사이트 분석 원본 레퍼런스 |
| [references/APPLE-HIG.md](./references/APPLE-HIG.md) | Apple 공식 macOS 디자인 문서 인덱스 |

## 7. Decision workflow

새 UI 또는 큰 시각 변경은 다음 순서로 검토한다.

1. 사용자 목표와 상태를 정의한다.
2. 기존 컴포넌트와 semantic token으로 해결 가능한지 확인한다.
3. light/dark, hover, pressed, disabled, waiting, error 상태를 명시한다. custom focus 시각화는 필요한 경우에만 선택적으로 설계한다.
4. 키보드 조작, 포인터, VoiceOver, contrast, Reduce Motion 영향을 검토한다. focus 효과를 추가하면 layout을 바꾸지 않는 subtle background state layer를 우선한다.
5. HUD 변경이면 레이아웃 안정성과 성능을 측정한다.
6. 새로운 토큰이나 variant가 필요하면 이 문서를 먼저 갱신한다.

## 8. Adoption strategy

전체 교체가 아니라 점진적으로 도입한다.

1. 문서와 semantic token 이름을 승인한다.
2. 기존 `Picky/DesignSystem.swift`와 `Picky/HUD/PickyHUDTypography.swift`를 새 기준에 매핑한다.
3. Conversation Card와 Composer를 첫 파일럿으로 검수한다.
4. HUD Dock, Quick Input, Companion/Settings, auxiliary panels 순으로 확장한다.
5. 각 단계에서 [AUDIT.md](./AUDIT.md)의 기준으로 전후를 기록한다.

현재 문서는 **foundation draft**다. 컴포넌트 리디자인이나 기존 토큰의 일괄 변경을 승인하지 않는다.
