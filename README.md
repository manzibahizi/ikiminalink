# IkiminaLink Smart Savings (v0.1)

Shared, tamper-evident record of an Ikimina group's contributions, loans and repayments.
The contract holds no money (amounts are RWF figures) and stores no personal details.

## Setup
Requires Node.js 22.
```
npm install
npm test          # 17 tests
npm run coverage  # solidity-coverage
npm run gas       # gas report
```
Static analysis (Slither and solc 0.8.28 needed): `slither contracts/IkiminaLink.sol`

## Deploy
The constructor takes four different addresses: chairperson, treasurer, secretary, auditor.

## Roles
| Role | Can do |
|---|---|
| Member | request a loan |
| Treasurer | record contributions and repayments, disburse |
| Chairperson | approve or reject loans, reverse entries, replace officers, record the treasurer's own payments |
| Secretary | add and remove members, record minutes |
| Auditor | record audit reports; all records are readable |

## Rules
Loan limit is 3 x savings and the available pool; one open loan per member; no interest;
nobody approves or disburses their own loan.
