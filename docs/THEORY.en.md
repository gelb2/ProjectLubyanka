# Theoretical basis of the Lubyanka Methodology

[한국어 · 원고 전문](이론적-근거.md) · [Modules, code, and tests](../packages/lubyanka/src/core/README.en.md)

| Manuscript | Topic |
| --- | --- |
| [0001](#m0001) | Axioms, compartmentalization, environmental control, and independent inspection |
| [0002](#m0002) | The four principles in the development workflow |
| [0003](#m0003) | Gosplan and Voenpred |
| [0004](#m0004) | Session lifetime and decision authority |
| [0005](#m0005) | Local corrections and clean retries after rejection |
| [0006](#m0006) | Scope of the theory |
| [0007](#m0007) | Razbor and post-task audits |
| [0008](#m0008) | Amendment v1.1: preliminary review and worker isolation |
| [0009](#m0009) | ADR-001: core and host boundaries |
| [0010](#m0010) | ADR-002: termination authority, deltas, and proof of halt |
| [0011](#m0011) | ADR-002 addendum: scope across all packages and modules |

<a id="m0001"></a>

## 0001 · Axioms, compartmentalization, environmental control, and independent inspection

Establishes four design principles: pinned user acceptance criteria, worker compartmentalization, environment control, and independent review.

[Full Korean text](이론적-근거.md#m0001) · [Archived manuscript](../notes-research/manuscripts/originals/0001/chat.txt)

<a id="m0002"></a>

## 0002 · The four principles in the development workflow

Translates the four principles into Sharashka-Politruk information separation and brownfield characterization while addressing shared model misreading.

[Full Korean text](이론적-근거.md#m0002) · [Archived manuscript](../notes-research/manuscripts/originals/0002/chat.txt)

<a id="m0003"></a>

## 0003 · Gosplan and Voenpred

Defines Gosplan ledger contracts and Voenpred independent automated inspection to prevent partial completion and relaxed tests.

[Full Korean text](이론적-근거.md#m0003) · [Archived manuscript](../notes-research/manuscripts/originals/0003/chat.txt)

<a id="m0004"></a>

## 0004 · Session lifetime and decision authority

Specifies a lifecycle that runs each task in a fresh disposable session while preserving only contracts and verdict evidence in the ledger.

[Full Korean text](이론적-근거.md#m0004) · [Archived manuscript](../notes-research/manuscripts/originals/0004/chat.txt)

<a id="m0005"></a>

## 0005 · Local corrections and clean retries after rejection

Separates local patching for simple build errors from immediate purge and cumulative blocking for structurally tainted candidates.

[Full Korean text](이론적-근거.md#m0005) · [Archived manuscript](../notes-research/manuscripts/originals/0005/chat.txt)

<a id="m0006"></a>

## 0006 · Scope of the theory

States that the preceding manuscripts form the theoretical foundation for the entire Lubyanka methodology and its inter-module checks.

[Full Korean text](이론적-근거.md#m0006) · [Archived manuscript](../notes-research/manuscripts/originals/0006/chat.txt)

<a id="m0007"></a>

## 0007 · Razbor and post-task audits

Defines the Razbor post-mortem audit, which traces residual defects and issues user-ratified ECNs with evidence coordinates and patches.

[Full Korean text](이론적-근거.md#m0007) · [Archived manuscript](../notes-research/manuscripts/originals/0007/chat.txt)

<a id="m0008"></a>

## 0008 · Amendment v1.1: preliminary review and worker isolation

Specifies five-axis pre-implementation intake, worker file/turn/time isolation, structured abort verification, interface handoffs, and partial quarantine.

[Full Korean text](이론적-근거.md#m0008) · [Archived manuscript](../notes-research/manuscripts/originals/0008/chat.txt)

<a id="m0009"></a>

## 0009 · ADR-001: core and host boundaries

Establishes host independence (ADR-001), where the core owns order, isolation, integrity, and verdicts while hosts supply policies and verifiers through ports.

[Full Korean text](이론적-근거.md#m0009) · [Archived manuscript](../notes-research/manuscripts/originals/0009/chat.txt)

<a id="m0010"></a>

## 0010 · ADR-002: termination authority, deltas, and proof of halt

Assigns termination authority to the controller with three local patches for convergent errors, immediate purge for deception or tampering, and halt-proof quarantine (ADR-002).

[Full Korean text](이론적-근거.md#m0010) · [Archived manuscript](../notes-research/manuscripts/originals/0010/chat.txt)

<a id="m0011"></a>

## 0011 · ADR-002 addendum: scope across all packages and modules

Addendum mandating that ADR-002 applies across all Lubyanka packages and modules and is enforced through code and verification scripts.

[Full Korean text](이론적-근거.md#m0011) · [Archived manuscript](../notes-research/manuscripts/originals/0011/chat.txt)
