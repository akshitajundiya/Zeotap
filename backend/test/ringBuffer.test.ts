import { describe, it, expect } from "vitest";
import { RingBuffer } from "../src/ingest/ringBuffer.js";

describe("RingBuffer", () => {
  it("FIFO order under normal load", () => {
    const rb = new RingBuffer<number>(4);
    [1, 2, 3].forEach((n) => rb.push(n));
    expect(rb.size).toBe(3);
    expect(rb.pop()).toBe(1);
    expect(rb.pop()).toBe(2);
    expect(rb.pop()).toBe(3);
    expect(rb.pop()).toBeUndefined();
  });

  it("drops oldest when full and counts drops", () => {
    const rb = new RingBuffer<number>(3);
    [1, 2, 3, 4, 5].forEach((n) => rb.push(n));
    expect(rb.dropped).toBe(2);
    expect(rb.size).toBe(3);
    // After 5 pushes into capacity 3, contents should be [3,4,5].
    expect(rb.pop()).toBe(3);
    expect(rb.pop()).toBe(4);
    expect(rb.pop()).toBe(5);
  });

  it("drain pulls up to N items in FIFO order", () => {
    const rb = new RingBuffer<number>(10);
    for (let i = 0; i < 7; i++) rb.push(i);
    expect(rb.drain(5)).toEqual([0, 1, 2, 3, 4]);
    expect(rb.size).toBe(2);
    expect(rb.drain(50)).toEqual([5, 6]);
    expect(rb.size).toBe(0);
  });

  it("utilization reports the right fraction", () => {
    const rb = new RingBuffer<number>(10);
    for (let i = 0; i < 5; i++) rb.push(i);
    expect(rb.utilization).toBe(0.5);
  });
});
