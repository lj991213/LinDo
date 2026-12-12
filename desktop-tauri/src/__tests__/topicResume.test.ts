import { expect, it, afterEach } from "vitest";
import { createTopicPositions, chooseResumeFloor, clearTopicPositions } from "../lib/topicResume";

afterEach(clearTopicPositions);
it("tracks the last actually viewed floor, independently from the highest read floor", () => {
  const positions = createTopicPositions(42);
  positions.record(123, 40);
  positions.record(123, 17);
  positions.flush();
  expect(createTopicPositions(42).get(123)).toBe(17);
  expect(createTopicPositions(43).get(123)).toBeUndefined();
  expect(createTopicPositions(0).get(123)).toBeUndefined();
  positions.record(123, 1);
  positions.flush();
  expect(createTopicPositions(42).get(123)).toBeUndefined();
});
it("explicit floor, footer, filters and refresh never pick an unrelated saved floor", () => {
  const options = { resumeTab: true };
  expect(chooseResumeFloor(options, 20, 17)).toBe(20);
  expect(chooseResumeFloor(options, undefined, 17)).toBe(17);
  expect(chooseResumeFloor({ ...options, floor: 1 }, 20, 17)).toBe(1);
  expect(chooseResumeFloor({ ...options, floor: 9 }, 20, 17)).toBe(9);
  expect(chooseResumeFloor({ ...options, focusFooter: true }, 20, 17)).toBe(1);
  for(const key of ["forceRefresh","filterSwitch","inPlace","summary","onlyOp"]) {
    expect(chooseResumeFloor({ ...options, [key]:true }, 20, 17)).toBeNull();
  }
  expect(chooseResumeFloor(undefined, undefined, 17)).toBeNull();
});
it("rejects invalid values and clears pending writes with local history", () => {
  const positions = createTopicPositions(42);
  for(const invalid of [-1,NaN,Infinity,3.5,1e12]) positions.record(123, invalid);
  expect(positions.get(123)).toBeUndefined();
  positions.record(5, 9);
  positions.flush();
  positions.record(6, 10);
  clearTopicPositions();
  positions.flush();
  expect(createTopicPositions(42).get(5)).toBeUndefined();
  expect(createTopicPositions(42).get(6)).toBeUndefined();
});
