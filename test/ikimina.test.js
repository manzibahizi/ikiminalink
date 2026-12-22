const { expect } = require("chai");
const { ethers } = require("hardhat");
const Z = ethers.ZeroHash, A = ethers.ZeroAddress, H = ethers.id("ref");
const R = { Chair: 0, Treasurer: 1, Secretary: 2, Auditor: 3 };

async function setup() {
  const [chair, treas, sec, aud, alice, bob, out] = await ethers.getSigners();
  const c = await ethers.deployContract("IkiminaLink", [chair.address, treas.address, sec.address, aud.address]);
  for (const m of [alice, bob, chair, treas]) await c.connect(sec).addMember(m.address);
  const save = (m, amt, by = treas) => c.connect(by).recordContribution(m.address, amt, H);
  const fails = (tx, e) => expect(tx).to.be.revertedWithCustomError(c, e);
  return { c, chair, treas, sec, aud, alice, bob, out, save, fails };
}
// alice saves 100, bob 500, alice requests 200
async function withLoan() {
  const x = await setup();
  await x.save(x.alice, 100); await x.save(x.bob, 500);
  await x.c.connect(x.alice).requestLoan(200);
  return x;
}

describe("deployment and officers", () => {
  it("sets the four officers", async () => {
    const { c, chair, aud } = await setup();
    expect(await c.officer(R.Chair)).to.equal(chair.address);
    expect(await c.officer(R.Auditor)).to.equal(aud.address);
  });
  it("rejects zero or repeated officers at deployment", async () => {
    const [a, b, d] = await ethers.getSigners();
    const F = await ethers.getContractFactory("IkiminaLink");
    await expect(F.deploy(A, a.address, b.address, d.address)).to.be.revertedWithCustomError(F, "ZeroAddress");
    await expect(F.deploy(a.address, a.address, b.address, d.address)).to.be.revertedWithCustomError(F, "OfficerConflict");
  });
  it("lets only the chairperson replace officers", async () => {
    const { c, treas, sec, out, fails } = await setup();
    await fails(c.connect(treas).setOfficer(R.Treasurer, out.address), "NotAuthorised");
    await fails(c.setOfficer(R.Treasurer, A), "ZeroAddress");
    await fails(c.setOfficer(R.Treasurer, sec.address), "OfficerConflict");
    await expect(c.setOfficer(R.Treasurer, out.address)).to.emit(c, "OfficerSet").withArgs(R.Treasurer, out.address);
  });
});

describe("members", () => {
  it("adds and removes, secretary only", async () => {
    const { c, sec, out, alice, fails } = await setup();
    await fails(c.connect(out).addMember(out.address), "NotAuthorised");
    await fails(c.connect(sec).addMember(A), "ZeroAddress");
    await fails(c.connect(sec).addMember(alice.address), "AlreadyMember");
    await fails(c.connect(out).removeMember(alice.address), "NotAuthorised");
    await fails(c.connect(sec).removeMember(out.address), "NotMember");
    await expect(c.connect(sec).removeMember(alice.address)).to.emit(c, "MemberRemoved");
  });
  it("keeps members who have savings", async () => {
    const { c, sec, alice, save, fails } = await setup();
    await save(alice, 10);
    await fails(c.connect(sec).removeMember(alice.address), "MemberHasBalance");
  });
});

describe("contributions", () => {
  it("records savings and totals", async () => {
    const { c, alice, save } = await setup();
    await expect(save(alice, 100)).to.emit(c, "ContributionRecorded").withArgs(1, alice.address, 100, H);
    expect((await c.members(alice.address)).savings).to.equal(100);
    expect(await c.totalSavings()).to.equal(100);
  });
  it("rejects wrong caller and bad input", async () => {
    const { c, treas, alice, out, save, fails } = await setup();
    await fails(save(alice, 1, alice), "NotAuthorised");
    await fails(save(out, 1), "NotMember");
    await fails(save(alice, 0), "ZeroAmount");
    await fails(c.connect(treas).recordContribution(alice.address, 1, Z), "ZeroHash");
  });
  it("needs the chairperson for the treasurer's own money", async () => {
    const { c, chair, treas, save, fails } = await setup();
    await fails(save(treas, 5), "NotAuthorised");
    await expect(save(treas, 5, chair)).to.emit(c, "ContributionRecorded");
  });
  it("reverses a wrong entry once", async () => {
    const { c, chair, treas, alice, save, fails } = await setup();
    await save(alice, 100); await save(chair, 10);
    await fails(c.connect(treas).reverseContribution(1, H), "NotAuthorised");
    await fails(c.reverseContribution(9, H), "UnknownRecord");
    await fails(c.reverseContribution(2, H), "NotAuthorised");
    await fails(c.reverseContribution(1, Z), "ZeroHash");
    await expect(c.reverseContribution(1, H)).to.emit(c, "ContributionReversed");
    await fails(c.reverseContribution(1, H), "AlreadyReversed");
    expect(await c.totalSavings()).to.equal(10);
  });
  it("cannot reverse money already committed to loans", async () => {
    const { c, fails } = await withLoan();
    await c.approveLoan(1);
    await fails(c.reverseContribution(2, H), "InsufficientPool");
  });
});

describe("loans", () => {
  it("checks a request", async () => {
    const { c, alice, bob, out, fails } = await withLoan();
    await fails(c.connect(out).requestLoan(1), "NotMember");
    await fails(c.connect(bob).requestLoan(0), "ZeroAmount");
    await fails(c.connect(alice).requestLoan(1), "OpenLoanExists");
    await fails(c.connect(bob).requestLoan(1501), "OverLoanLimit");
  });
  it("approves with limits, chairperson only", async () => {
    const { c, alice, bob, fails } = await withLoan();
    await fails(c.connect(bob).approveLoan(1), "NotAuthorised");
    await fails(c.approveLoan(9), "UnknownRecord");
    await c.connect(bob).requestLoan(601);
    await fails(c.approveLoan(2), "InsufficientPool");
    await expect(c.approveLoan(1)).to.emit(c, "LoanApproved");
    await fails(c.approveLoan(1), "WrongStatus");
    expect(await c.committed()).to.equal(200);
  });
  it("rechecks savings and blocks self-approval", async () => {
    const { c, chair, save, fails } = await withLoan();
    await c.reverseContribution(1, H);
    await fails(c.approveLoan(1), "OverLoanLimit");
    await save(chair, 100);
    await c.connect(chair).requestLoan(50);
    await fails(c.approveLoan(2), "NotAuthorised");
  });
  it("rejects a request and frees the member", async () => {
    const { c, alice, fails } = await withLoan();
    await fails(c.connect(alice).rejectLoan(1), "NotAuthorised");
    await expect(c.rejectLoan(1)).to.emit(c, "LoanRejected");
    await fails(c.rejectLoan(1), "WrongStatus");
    await expect(c.connect(alice).requestLoan(10)).to.emit(c, "LoanRequested");
  });
  it("disburses, treasurer only and not to themselves", async () => {
    const { c, chair, treas, save, fails } = await withLoan();
    await fails(c.connect(treas).disburseLoan(1), "WrongStatus");
    await c.approveLoan(1);
    await fails(c.disburseLoan(1), "NotAuthorised");
    await expect(c.connect(treas).disburseLoan(1)).to.emit(c, "LoanDisbursed");
    await save(treas, 100, chair);
    await c.connect(treas).requestLoan(50);
    await c.approveLoan(2);
    await fails(c.connect(treas).disburseLoan(2), "NotAuthorised");
  });
  it("records repayments until repaid", async () => {
    const { c, treas, alice, fails } = await withLoan();
    const pay = (amt, ref = H) => c.connect(treas).recordRepayment(1, amt, ref);
    await fails(pay(1), "WrongStatus");
    await c.approveLoan(1); await c.connect(treas).disburseLoan(1);
    await fails(c.connect(alice).recordRepayment(1, 1, H), "NotAuthorised");
    await fails(pay(0), "ZeroAmount");
    await fails(pay(1, Z), "ZeroHash");
    await fails(pay(201), "Overpayment");
    await pay(50);
    await expect(pay(150)).to.emit(c, "RepaymentRecorded");
    expect((await c.loans(1)).status).to.equal(4);
    expect(await c.committed()).to.equal(0);
    expect((await c.members(alice.address)).openLoan).to.equal(0);
  });
});

describe("minutes and audit", () => {
  it("records hashes by the right officer only", async () => {
    const { c, sec, aud, out, fails } = await setup();
    await expect(c.connect(sec).recordMinutes(H)).to.emit(c, "MinutesRecorded");
    await expect(c.connect(aud).recordAudit(H)).to.emit(c, "AuditRecorded");
    await fails(c.connect(out).recordMinutes(H), "NotAuthorised");
    await fails(c.connect(out).recordAudit(H), "NotAuthorised");
    await fails(c.connect(sec).recordMinutes(Z), "ZeroHash");
    await fails(c.connect(aud).recordAudit(Z), "ZeroHash");
  });
});
