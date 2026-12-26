// Keep the suite deterministic regardless of the caller's terminal env.
// Tests that need color spawn a child with an explicit FORCE_COLOR.
delete process.env.FORCE_COLOR;
process.env.NO_COLOR = '1';
