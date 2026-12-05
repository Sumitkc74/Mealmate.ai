import { assertTransactionSupport } from '../config/db';

describe('assertTransactionSupport', () => {
  it('accepts a replica-set member', () => {
    expect(() => assertTransactionSupport({ setName: 'rs0' })).not.toThrow();
  });

  it('accepts a mongos (sharded cluster)', () => {
    expect(() => assertTransactionSupport({ msg: 'isdbgrid' })).not.toThrow();
  });

  it('rejects standalone mongod with a clear message', () => {
    expect(() => assertTransactionSupport({})).toThrow(
      /transaction support required.*standalone/i
    );
  });
});
