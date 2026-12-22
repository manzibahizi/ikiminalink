// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title IkiminaLink Smart Savings
/// @author manzibahizi
/// @notice Shared record of an Ikimina group's contributions, loans and repayments.
/// Amounts are in RWF. The contract holds no money; personal details stay off-chain.
contract IkiminaLink {
    enum Role { Chairperson, Treasurer, Secretary, Auditor }
    enum Status { Requested, Approved, Rejected, Disbursed, Repaid }

    struct Member { bool active; uint128 savings; uint256 openLoan; }
    struct Contribution { address member; uint128 amount; bool reversed; bytes32 ref; }
    struct Loan { address borrower; uint128 amount; uint128 repaid; Status status; }

    /// @notice Loan limit as a multiple of the member's savings
    uint256 public constant LOAN_MULTIPLE = 3;

    mapping(Role role => address holder) public officer;
    mapping(address account => Member data) public members;
    mapping(uint256 id => Contribution data) public contributions;
    mapping(uint256 id => Loan data) public loans;
    uint256 public contributionCount;
    uint256 public loanCount;
    uint256 public totalSavings;
    /// @notice Approved or disbursed money not yet repaid
    uint256 public committed;

    event OfficerSet(Role indexed role, address indexed account);
    event MemberAdded(address indexed member);
    event MemberRemoved(address indexed member);
    event ContributionRecorded(uint256 indexed id, address indexed member, uint256 amount, bytes32 ref);
    event ContributionReversed(uint256 indexed id, bytes32 reason);
    event LoanRequested(uint256 indexed id, address indexed borrower, uint256 amount);
    event LoanApproved(uint256 indexed id);
    event LoanRejected(uint256 indexed id);
    event LoanDisbursed(uint256 indexed id);
    event RepaymentRecorded(uint256 indexed id, uint256 amount, bytes32 ref);
    event MinutesRecorded(bytes32 indexed documentHash);
    event AuditRecorded(bytes32 indexed reportHash);

    error NotAuthorised();
    error ZeroAddress();
    error ZeroAmount();
    error ZeroHash();
    error OfficerConflict();
    error AlreadyMember();
    error NotMember();
    error MemberHasBalance();
    error OpenLoanExists();
    error OverLoanLimit();
    error InsufficientPool();
    error WrongStatus();
    error UnknownRecord();
    error AlreadyReversed();
    error Overpayment();

    modifier only(Role role) {
        if (msg.sender != officer[role]) revert NotAuthorised();
        _;
    }

    /// @notice Each officer must be a different address
    constructor(address chairperson, address treasurer, address secretary, address auditor) {
        _setOfficer(Role.Chairperson, chairperson);
        _setOfficer(Role.Treasurer, treasurer);
        _setOfficer(Role.Secretary, secretary);
        _setOfficer(Role.Auditor, auditor);
    }

    /// @notice Replace an officer (chairperson only)
    function setOfficer(Role role, address account) external only(Role.Chairperson) {
        _setOfficer(role, account);
    }

    function addMember(address account) external only(Role.Secretary) {
        if (account == address(0)) revert ZeroAddress();
        if (members[account].active) revert AlreadyMember();
        members[account].active = true;
        emit MemberAdded(account);
    }

    function removeMember(address account) external only(Role.Secretary) {
        Member storage m = members[account];
        if (!m.active) revert NotMember();
        if (m.savings != 0 || m.openLoan != 0) revert MemberHasBalance();
        m.active = false;
        emit MemberRemoved(account);
    }

    /// @notice Record money received outside the chain
    function recordContribution(address member, uint128 amount, bytes32 ref) external returns (uint256 id) {
        _requireCashOfficer(member);
        if (!members[member].active) revert NotMember();
        if (amount == 0) revert ZeroAmount();
        if (ref == bytes32(0)) revert ZeroHash();
        id = ++contributionCount;
        contributions[id] = Contribution(member, amount, false, ref);
        members[member].savings += amount;
        totalSavings += amount;
        emit ContributionRecorded(id, member, amount, ref);
    }

    /// @notice Correct a wrong entry; the original stays visible
    function reverseContribution(uint256 id, bytes32 reason) external only(Role.Chairperson) {
        Contribution storage c = contributions[id];
        if (c.member == address(0)) revert UnknownRecord();
        if (c.member == msg.sender) revert NotAuthorised();
        if (c.reversed) revert AlreadyReversed();
        if (reason == bytes32(0)) revert ZeroHash();
        if (totalSavings - c.amount < committed) revert InsufficientPool();
        c.reversed = true;
        members[c.member].savings -= c.amount;
        totalSavings -= c.amount;
        emit ContributionReversed(id, reason);
    }

    function requestLoan(uint128 amount) external returns (uint256 id) {
        Member storage m = members[msg.sender];
        if (!m.active) revert NotMember();
        if (amount == 0) revert ZeroAmount();
        if (m.openLoan != 0) revert OpenLoanExists();
        if (amount > m.savings * LOAN_MULTIPLE) revert OverLoanLimit();
        id = ++loanCount;
        loans[id] = Loan(msg.sender, amount, 0, Status.Requested);
        m.openLoan = id;
        emit LoanRequested(id, msg.sender, amount);
    }

    function approveLoan(uint256 id) external only(Role.Chairperson) {
        Loan storage l = _loanIn(id, Status.Requested);
        if (l.borrower == msg.sender) revert NotAuthorised();
        if (l.amount > members[l.borrower].savings * LOAN_MULTIPLE) revert OverLoanLimit();
        if (l.amount > totalSavings - committed) revert InsufficientPool();
        l.status = Status.Approved;
        committed += l.amount;
        emit LoanApproved(id);
    }

    function rejectLoan(uint256 id) external only(Role.Chairperson) {
        Loan storage l = _loanIn(id, Status.Requested);
        l.status = Status.Rejected;
        members[l.borrower].openLoan = 0;
        emit LoanRejected(id);
    }

    function disburseLoan(uint256 id) external only(Role.Treasurer) {
        Loan storage l = _loanIn(id, Status.Approved);
        if (l.borrower == msg.sender) revert NotAuthorised();
        l.status = Status.Disbursed;
        emit LoanDisbursed(id);
    }

    function recordRepayment(uint256 id, uint128 amount, bytes32 ref) external {
        Loan storage l = _loanIn(id, Status.Disbursed);
        _requireCashOfficer(l.borrower);
        if (amount == 0) revert ZeroAmount();
        if (ref == bytes32(0)) revert ZeroHash();
        if (amount > l.amount - l.repaid) revert Overpayment();
        l.repaid += amount;
        committed -= amount;
        if (l.repaid == l.amount) {
            l.status = Status.Repaid;
            members[l.borrower].openLoan = 0;
        }
        emit RepaymentRecorded(id, amount, ref);
    }

    function recordMinutes(bytes32 documentHash) external only(Role.Secretary) {
        if (documentHash == bytes32(0)) revert ZeroHash();
        emit MinutesRecorded(documentHash);
    }

    function recordAudit(bytes32 reportHash) external only(Role.Auditor) {
        if (reportHash == bytes32(0)) revert ZeroHash();
        emit AuditRecorded(reportHash);
    }

    /// @dev Treasurer handles cash, except their own, which the chairperson records
    function _requireCashOfficer(address member) private view {
        Role role = member == officer[Role.Treasurer] ? Role.Chairperson : Role.Treasurer;
        if (msg.sender != officer[role]) revert NotAuthorised();
    }

    function _setOfficer(Role role, address account) private {
        if (account == address(0)) revert ZeroAddress();
        for (uint256 i = 0; i < 4; ++i) {
            if (officer[Role(i)] == account) revert OfficerConflict();
        }
        officer[role] = account;
        emit OfficerSet(role, account);
    }

    function _loanIn(uint256 id, Status status) private view returns (Loan storage l) {
        l = loans[id];
        if (l.borrower == address(0)) revert UnknownRecord();
        if (l.status != status) revert WrongStatus();
    }
}
