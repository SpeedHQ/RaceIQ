import { describe, expect, test } from "bun:test";
import { carSetupToKnobValues, summarizeCarSetup } from "../../../src/carsetup";
import { parseCarSetup, type WireField } from "../../../src/carsetup-wire";
import { patchCarSetup } from "../../../src/carsetup-writer";

function float32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeFloatLE(value, 0);
  return buf;
}

function float64(value: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeDoubleLE(value, 0);
  return buf;
}

const float = (no: number, value: number): WireField => ({ no, type: "float", value });
const message = (no: number, ...fields: WireField[]): WireField => ({ no, type: "message", fields });

describe("AC EVO setup wire decoding", () => {
  test("decodes every wire type with offsets into the whole file", () => {
    const file = Buffer.concat([
      Buffer.from([0x08, 0xac, 0x02]),
      Buffer.from([0x11]), float64(1.5),
      Buffer.from([0x1d]), float32(2.5),
      Buffer.from([0x22, 0x05, 0x0d]), float32(3.5),
      Buffer.from([0x2a, 0x03]), Buffer.from("abc"),
      Buffer.from([0x32, 0x08]), float32(1), float32(2),
    ]);
    expect(parseCarSetup(file)).toEqual({
      presetId: null,
      raw: [
        { no: 1, type: "varint", value: "300", tagStart: 0, valueStart: 1, valueEnd: 3 },
        { no: 2, type: "fixed64", double: 1.5, tagStart: 3, valueStart: 4, valueEnd: 12 },
        { no: 3, type: "float", value: 2.5, tagStart: 12, valueStart: 13, valueEnd: 17 },
        {
          no: 4, type: "message", tagStart: 17, lenStart: 18, lenEnd: 19, valueStart: 19, valueEnd: 24,
          fields: [{ no: 1, type: "float", value: 3.5, tagStart: 19, valueStart: 20, valueEnd: 24 }],
        },
        { no: 5, type: "string", value: "abc", tagStart: 24, lenStart: 25, lenEnd: 26, valueStart: 26, valueEnd: 29 },
        { no: 6, type: "bytes", hex: "0000803f00000040", floats: [1, 2], tagStart: 29, lenStart: 30, lenEnd: 31, valueStart: 31, valueEnd: 39 },
      ],
    });
  });

  const malformed: [name: string, bytes: Buffer][] = [
    ["field number 0", Buffer.from([0x00, 0x01])],
    ["a group wire type", Buffer.from([0x0b])],
    ["an unterminated varint", Buffer.from([0x08, 0x80])],
    ["a cut-off float", Buffer.from([0x0d, 0x00, 0x00])],
    ["a length past the end", Buffer.from([0x12, 0x05, 0x61])],
  ];
  for (const [name, bytes] of malformed) {
    test(`rejects ${name}`, () => {
      expect(parseCarSetup(bytes)).toBeNull();
    });
  }
});

describe("AC EVO setup semantics", () => {
  test("ranges annotate only knobs that have one", () => {
    const setup = { presetId: null, raw: [message(1, float(2, 14), message(3, float(1, 55))), message(6, float(5, 4))] };
    const sections = summarizeCarSetup(setup, { brakeBias: { min: 50, max: 65, step: 0.1 }, rearWing: { status: "fixed" } });
    expect(sections).toEqual([
      {
        title: "Front",
        rows: [
          { label: "Brake bias", value: "55% front", num: 55, min: 50, max: 65 },
          { label: "Steer ratio", value: "14" },
        ],
      },
      { title: "Aero & ride height", rows: [{ label: "Rear wing", value: "4" }] },
    ]);
  });

  test("the left wheel supplies shared axle knobs, with an omitted toe meaning 0", () => {
    const setup = { presetId: null, raw: [message(4, float(1, 26)), message(4, float(2, -3.5), float(3, 0.25), float(7, 2))] };
    expect(carSetupToKnobValues(setup)).toEqual({ frontLeftTyrePressure: 26, frontToe: 0, frontCamber: -3.5 });
    expect(summarizeCarSetup(setup).at(-1)).toEqual({ title: "Fuel & strategy", rows: [{ label: "Tyre compound", value: "2" }] });
  });

  test("patching refuses absent fields and fields of another type", () => {
    const floatArb = Buffer.concat([Buffer.from([0x0a, 0x05, 0x0d]), float32(28_000)]);
    expect(() => patchCarSetup(floatArb, [{ knob: "frontARB", value: 1 }])).toThrow('knob "frontARB" — expected a packed-floats field, found float');
    expect(() => patchCarSetup(floatArb, [{ knob: "rearWing", value: 3 }])).toThrow('could not locate the field for knob "rearWing"');
  });
});
