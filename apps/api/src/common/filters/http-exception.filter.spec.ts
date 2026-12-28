import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ArgumentsHost, NotFoundException } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';

function answer(err: unknown) {
  const out = { status: 0, body: {} as { message?: unknown } };
  const res = { status(s: number) { out.status = s; return this; }, json(b: object) { out.body = b; } };
  const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ method: 'GET', url: '/x' }) }) };
  const filter = new HttpExceptionFilter();
  (filter as unknown as { logger: object }).logger = { warn: () => undefined, error: () => undefined };
  filter.catch(err, host as unknown as ArgumentsHost);
  return out;
}

describe('HttpExceptionFilter', () => {
  it('answers 400 for a value the database refuses, without leaking its message', () => {
    for (const code of ['22P02', '22003', '22007', '22008', '22021', '22001']) {
      const r = answer(Object.assign(new Error('column "secret" is bad'), { code }));
      assert.equal(r.status, 400, code);
      assert.doesNotMatch(String(r.body.message), /secret/);
    }
  });

  it('keeps 500 for other failures and the status of HTTP errors', () => {
    assert.equal(answer(Object.assign(new Error('x'), { code: '42703' })).status, 500);
    assert.equal(answer(new Error('boom')).status, 500);
    assert.equal(answer(new NotFoundException('nope')).status, 404);
  });
});
