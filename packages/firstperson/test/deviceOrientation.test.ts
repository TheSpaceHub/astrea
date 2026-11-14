import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeviceOrientationSource } from "../src/deviceOrientation";

function installWindow(overrides: Record<string, unknown> = {}) {
  const fakeWindow = Object.assign(new EventTarget(), {
    isSecureContext: true,
    screen: { orientation: { angle: 0 } },
    DeviceOrientationEvent: class {},
    ...overrides,
  });
  vi.stubGlobal("window", fakeWindow);
  return fakeWindow;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createDeviceOrientationSource", () => {
  it("requires a secure context", async () => {
    installWindow({ isSecureContext: false });

    await expect(createDeviceOrientationSource().start()).rejects.toThrow(/require HTTPS/i);
  });

  it("reports browsers without device orientation support", async () => {
    installWindow({ DeviceOrientationEvent: undefined });

    await expect(createDeviceOrientationSource().start()).rejects.toThrow(/does not support/i);
  });

  it("calibrates the initial pose, follows motion, and removes listeners when stopped", async () => {
    const fakeWindow = installWindow();
    const source = createDeviceOrientationSource();
    await source.start();
    fakeWindow.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha: 0, beta: 0, gamma: 0 }));
    expect(source.read().quaternion).toEqual([0, 0, 0, 1]);

    fakeWindow.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha: 90, beta: 0, gamma: 0 }));
    const updatedPose = source.read();
    expect(updatedPose.quaternion).not.toEqual([0, 0, 0, 1]);

    source.stop();
    const stoppedPose = source.read();
    fakeWindow.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha: 180, beta: 0, gamma: 0 }));
    expect(stoppedPose.quaternion).toEqual([0, 0, 0, 1]);
    expect(source.read()).toEqual(stoppedPose);
  });

  it("recalibrates after the screen orientation changes", async () => {
    const screenOrientation = Object.assign(new EventTarget(), { angle: 0 });
    const fakeWindow = installWindow({ screen: { orientation: screenOrientation } });
    const source = createDeviceOrientationSource();
    await source.start();

    fakeWindow.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha: 0, beta: 0, gamma: 0 }));
    fakeWindow.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha: 90, beta: 0, gamma: 0 }));
    expect(source.read().quaternion).not.toEqual([0, 0, 0, 1]);

    screenOrientation.dispatchEvent(new Event("change"));
    expect(source.read().quaternion).toEqual([0, 0, 0, 1]);
    fakeWindow.dispatchEvent(Object.assign(new Event("deviceorientation"), { alpha: 90, beta: 0, gamma: 0 }));
    expect(source.read().quaternion).toEqual([0, 0, 0, 1]);

    source.stop();
  });

  it("does not subscribe when iOS motion permission is denied", async () => {
    const requestPermission = vi.fn(async () => "denied");
    const DeviceOrientationEvent = class {
      static requestPermission = requestPermission;
    };
    const fakeWindow = installWindow({ DeviceOrientationEvent });
    const addListener = vi.spyOn(fakeWindow, "addEventListener");
    const source = createDeviceOrientationSource();

    await expect(source.start()).rejects.toThrow(/permission was denied/i);
    expect(addListener).not.toHaveBeenCalled();
  });
});
