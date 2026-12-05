"""
Pure-Python ARM7TDMI symbolic assembler that builds 3 original, legal,
self-contained Game Boy Advance (.gba) homebrew ROMs into static/homebrew/:

  1. neon_breaker.gba — 60 FPS Neon Brick Breaker with GBA PSG chiptune SFX
  2. star_runner.gba  — 60 FPS Arcade Space Meteor Dodger with starfield & boost
  3. pad_tester.gba   — Interactive GBA DualSense Button & Color Bar Tester

Zero copyrighted Nintendo ROM or BIOS data is included.
"""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Dict, List, Tuple

COND = {
    "eq": 0x0,
    "ne": 0x1,
    "cs": 0x2,
    "hs": 0x2,
    "cc": 0x3,
    "lo": 0x3,
    "mi": 0x4,
    "pl": 0x5,
    "vs": 0x6,
    "vc": 0x7,
    "hi": 0x8,
    "ls": 0x9,
    "ge": 0xA,
    "lt": 0xB,
    "gt": 0xC,
    "le": 0xD,
    "al": 0xE,
}

REG = {f"r{i}": i for i in range(16)}
REG.update({"sp": 13, "lr": 14, "pc": 15})

# 3x5 compact pixel font (3 bits wide x 5 rows high = 15 bits per glyph)
# Row 0 is top (bits 14..12), row 4 is bottom (bits 2..0)
FONT_3X5: Dict[str, int] = {
    " ": 0b000_000_000_000_000,
    "0": 0b111_101_101_101_111,
    "1": 0b010_110_010_010_111,
    "2": 0b111_001_111_100_111,
    "3": 0b111_001_111_001_111,
    "4": 0b101_101_111_001_001,
    "5": 0b111_100_111_001_111,
    "6": 0b111_100_111_101_111,
    "7": 0b111_001_001_001_001,
    "8": 0b111_101_111_101_111,
    "9": 0b111_101_111_001_111,
    "A": 0b010_101_111_101_101,
    "B": 0b110_101_110_101_110,
    "C": 0b111_100_100_100_111,
    "D": 0b110_101_101_101_110,
    "E": 0b111_100_110_100_111,
    "F": 0b111_100_110_100_100,
    "G": 0b111_100_101_101_111,
    "H": 0b101_101_111_101_101,
    "I": 0b111_010_010_010_111,
    "J": 0b001_001_001_101_111,
    "K": 0b101_101_110_101_101,
    "L": 0b100_100_100_100_111,
    "M": 0b101_111_111_101_101,
    "N": 0b111_101_101_101_101,
    "O": 0b111_101_101_101_111,
    "P": 0b111_101_111_100_100,
    "Q": 0b111_101_101_111_001,
    "R": 0b110_101_110_101_101,
    "S": 0b111_100_111_001_111,
    "T": 0b111_010_010_010_010,
    "U": 0b101_101_101_101_111,
    "V": 0b101_101_101_101_010,
    "W": 0b101_101_111_111_101,
    "X": 0b101_101_010_101_101,
    "Y": 0b101_101_010_010_010,
    "Z": 0b111_001_010_100_111,
    ":": 0b000_010_000_010_000,
    "-": 0b000_000_111_000_000,
    "+": 0b000_010_111_010_000,
    "!": 0b010_010_010_000_010,
}


def bgr555(r: int, g: int, b: int) -> int:
    """Convert 0..31 RGB components into GBA 15-bit BGR555 color."""
    return (r & 0x1F) | ((g & 0x1F) << 5) | ((b & 0x1F) << 10)


def encode_imm12(val: int) -> int | None:
    val &= 0xFFFFFFFF
    for rot in range(16):
        shifted = ((val << (rot * 2)) | (val >> (32 - rot * 2))) & 0xFFFFFFFF if rot else val
        if shifted <= 0xFF:
            return (rot << 8) | shifted
    return None


class ArmAsm:
    """Minimal, deterministic ARM7TDMI assembler for GBA ROMs (base 0x08000000)."""

    def __init__(self, title12: str, gamecode4: str) -> None:
        self.title12 = title12.ljust(12)[:12].encode("ascii")
        self.gamecode4 = gamecode4.ljust(4)[:4].encode("ascii")
        self.code_words: List[int | Tuple[str, str, int]] = []
        self.labels: Dict[str, int] = {}
        self.literals: List[int] = []
        self.literal_map: Dict[int, int] = {}
        self.data_blobs: List[Tuple[str, bytes]] = []
        self.base_addr = 0x08000000
        self.code_start = 0xC0

    def label(self, name: str) -> None:
        assert name not in self.labels, f"Duplicate label {name}"
        self.labels[name] = self.code_start + len(self.code_words) * 4

    def data(self, label_name: str, raw: bytes) -> None:
        padded = raw + (b"\x00" * ((4 - len(raw) % 4) % 4))
        self.data_blobs.append((label_name, padded))

    def _emit(self, word: int | Tuple[str, str, int]) -> None:
        self.code_words.append(word)

    def _dp(self, cond: str, op: int, s: int, rn: int, rd: int, imm: int | None = None, rm: int | None = None, shift_type: int = 0, shift_imm: int = 0) -> None:
        c = COND[cond] << 28
        if imm is not None:
            enc = encode_imm12(imm)
            if enc is None:
                raise ValueError(f"Immediate 0x{imm:X} not encodable in ARM DP")
            self._emit(c | (1 << 25) | (op << 21) | (s << 20) | (rn << 16) | (rd << 12) | enc)
        else:
            assert rm is not None
            op2 = ((shift_imm & 0x1F) << 7) | ((shift_type & 3) << 5) | rm
            self._emit(c | (op << 21) | (s << 20) | (rn << 16) | (rd << 12) | op2)

    def mov(self, rd: str, val: int | str, cond: str = "al", s: int = 0, lsl: int = 0, lsr: int = 0, asr: int = 0) -> None:
        if isinstance(val, int):
            if encode_imm12(val) is not None:
                self._dp(cond, 13, s, 0, REG[rd], imm=val)
            elif encode_imm12(~val & 0xFFFFFFFF) is not None:
                self._dp(cond, 15, s, 0, REG[rd], imm=(~val & 0xFFFFFFFF))
            else:
                self.ldr_lit(rd, val & 0xFFFFFFFF, cond=cond)
        else:
            st, si = (0, lsl) if lsl else (1, lsr) if lsr else (2, asr) if asr else (0, 0)
            self._dp(cond, 13, s, 0, REG[rd], rm=REG[val], shift_type=st, shift_imm=si)

    def add(self, rd: str, rn: str, val: int | str, cond: str = "al", lsl: int = 0, lsr: int = 0) -> None:
        if isinstance(val, int):
            self._dp(cond, 4, 0, REG[rn], REG[rd], imm=val)
        else:
            st, si = (0, lsl) if lsl else (1, lsr) if lsr else (0, 0)
            self._dp(cond, 4, 0, REG[rn], REG[rd], rm=REG[val], shift_type=st, shift_imm=si)

    def sub(self, rd: str, rn: str, val: int | str, cond: str = "al") -> None:
        if isinstance(val, int):
            self._dp(cond, 2, 0, REG[rn], REG[rd], imm=val)
        else:
            self._dp(cond, 2, 0, REG[rn], REG[rd], rm=REG[val])

    def rsb(self, rd: str, rn: str, val: int | str, cond: str = "al") -> None:
        if isinstance(val, int):
            self._dp(cond, 3, 0, REG[rn], REG[rd], imm=val)
        else:
            self._dp(cond, 3, 0, REG[rn], REG[rd], rm=REG[val])

    def and_(self, rd: str, rn: str, val: int | str, cond: str = "al") -> None:
        if isinstance(val, int):
            self._dp(cond, 0, 0, REG[rn], REG[rd], imm=val)
        else:
            self._dp(cond, 0, 0, REG[rn], REG[rd], rm=REG[val])

    def orr(self, rd: str, rn: str, val: int | str, cond: str = "al", lsl: int = 0) -> None:
        if isinstance(val, int):
            self._dp(cond, 12, 0, REG[rn], REG[rd], imm=val)
        else:
            self._dp(cond, 12, 0, REG[rn], REG[rd], rm=REG[val], shift_type=0, shift_imm=lsl)

    def eor(self, rd: str, rn: str, val: int | str, cond: str = "al") -> None:
        if isinstance(val, int):
            self._dp(cond, 1, 0, REG[rn], REG[rd], imm=val)
        else:
            self._dp(cond, 1, 0, REG[rn], REG[rd], rm=REG[val])

    def cmp(self, rn: str, val: int | str, cond: str = "al") -> None:
        if isinstance(val, int):
            self._dp(cond, 10, 1, REG[rn], 0, imm=val)
        else:
            self._dp(cond, 10, 1, REG[rn], 0, rm=REG[val])

    def tst(self, rn: str, val: int | str, cond: str = "al") -> None:
        if isinstance(val, int):
            self._dp(cond, 8, 1, REG[rn], 0, imm=val)
        else:
            self._dp(cond, 8, 1, REG[rn], 0, rm=REG[val])

    def mul(self, rd: str, rm: str, rs: str, cond: str = "al") -> None:
        assert REG[rd] != REG[rm], "ARM7TDMI MUL requires Rd != Rm"
        self._emit((COND[cond] << 28) | (REG[rd] << 16) | (REG[rs] << 8) | (0b1001 << 4) | REG[rm])

    def ldr(self, rd: str, rn: str, off: int = 0, cond: str = "al") -> None:
        u = 1 if off >= 0 else 0
        self._emit((COND[cond] << 28) | (1 << 26) | (1 << 24) | (u << 23) | (1 << 20) | (REG[rn] << 16) | (REG[rd] << 12) | (abs(off) & 0xFFF))

    def ldrb(self, rd: str, rn: str, off: int = 0, cond: str = "al") -> None:
        u = 1 if off >= 0 else 0
        self._emit((COND[cond] << 28) | (1 << 26) | (1 << 24) | (u << 23) | (1 << 22) | (1 << 20) | (REG[rn] << 16) | (REG[rd] << 12) | (abs(off) & 0xFFF))

    def str_(self, rd: str, rn: str, off: int = 0, cond: str = "al") -> None:
        u = 1 if off >= 0 else 0
        self._emit((COND[cond] << 28) | (1 << 26) | (1 << 24) | (u << 23) | (REG[rn] << 16) | (REG[rd] << 12) | (abs(off) & 0xFFF))

    def ldrh(self, rd: str, rn: str, off: int | str = 0, cond: str = "al") -> None:
        if isinstance(off, int):
            u = 1 if off >= 0 else 0
            a = abs(off) & 0xFF
            self._emit((COND[cond] << 28) | (1 << 24) | (u << 23) | (1 << 22) | (1 << 20) | (REG[rn] << 16) | (REG[rd] << 12) | ((a >> 4) << 8) | (0xB << 4) | (a & 0xF))
        else:
            self._emit((COND[cond] << 28) | (1 << 24) | (1 << 23) | (1 << 20) | (REG[rn] << 16) | (REG[rd] << 12) | (0xB << 4) | REG[off])

    def strh(self, rd: str, rn: str, off: int | str = 0, cond: str = "al") -> None:
        if isinstance(off, int):
            u = 1 if off >= 0 else 0
            a = abs(off) & 0xFF
            self._emit((COND[cond] << 28) | (1 << 24) | (u << 23) | (1 << 22) | (REG[rn] << 16) | (REG[rd] << 12) | ((a >> 4) << 8) | (0xB << 4) | (a & 0xF))
        else:
            self._emit((COND[cond] << 28) | (1 << 24) | (1 << 23) | (REG[rn] << 16) | (REG[rd] << 12) | (0xB << 4) | REG[off])

    def push(self, regs: List[str], cond: str = "al") -> None:
        mask = sum(1 << REG[r] for r in regs)
        self._emit((COND[cond] << 28) | (0b10010010 << 20) | (13 << 16) | mask)

    def pop(self, regs: List[str], cond: str = "al") -> None:
        mask = sum(1 << REG[r] for r in regs)
        self._emit((COND[cond] << 28) | (0b10001011 << 20) | (13 << 16) | mask)

    def b(self, target: str, cond: str = "al") -> None:
        self._emit(("B", cond, target))  # type: ignore[arg-type]

    def bl(self, target: str, cond: str = "al") -> None:
        self._emit(("BL", cond, target))  # type: ignore[arg-type]

    def bx(self, rm: str = "lr", cond: str = "al") -> None:
        self._emit((COND[cond] << 28) | 0x012FFF10 | REG[rm])

    def ldr_lit(self, rd: str, val: int, cond: str = "al") -> None:
        val &= 0xFFFFFFFF
        if val not in self.literal_map:
            self.literal_map[val] = len(self.literals)
            self.literals.append(val)
        self._emit(("LIT", cond, (REG[rd], self.literal_map[val])))  # type: ignore[arg-type]

    def ldr_addr(self, rd: str, label_name: str, cond: str = "al") -> None:
        self._emit(("ADDR", cond, (REG[rd], label_name)))  # type: ignore[arg-type]

    def build(self) -> bytes:
        lit_base = self.code_start + len(self.code_words) * 4
        # First resolve ADDR placeholders into literal pool slots
        resolved_words: List[int] = []
        extra_lits: List[int] = list(self.literals)
        extra_map: Dict[int, int] = dict(self.literal_map)

        data_base = lit_base + len(extra_lits) * 4
        # Pre-calculate data blob offsets (need 1 pass if ADDR adds literals)
        addr_indices = [i for i, w in enumerate(self.code_words) if isinstance(w, tuple) and w[0] == "ADDR"]
        # Reserve space for unique ADDR targets
        unique_addrs: Dict[str, int] = {}
        for idx in addr_indices:
            _, _, (_, lbl) = self.code_words[idx]  # type: ignore[misc]
            if lbl not in unique_addrs:
                unique_addrs[lbl] = len(extra_lits)
                extra_lits.append(0)

        data_base = lit_base + len(extra_lits) * 4
        cursor = data_base
        data_bytes = bytearray()
        for lbl, blob in self.data_blobs:
            self.labels[lbl] = self.base_addr + cursor
            data_bytes.extend(blob)
            cursor += len(blob)

        for lbl, slot in unique_addrs.items():
            target = self.labels[lbl]
            if target < self.base_addr:
                target += self.base_addr
            extra_lits[slot] = target

        for i, w in enumerate(self.code_words):
            pc = self.code_start + i * 4
            if isinstance(w, int):
                resolved_words.append(w)
            else:
                kind, cond, arg = w
                c = COND[cond] << 28
                if kind in ("B", "BL"):
                    target_off = self.labels[arg]  # type: ignore[index]
                    delta = (target_off - (pc + 8)) >> 2
                    link = (1 << 24) if kind == "BL" else 0
                    resolved_words.append(c | (0b101 << 25) | link | (delta & 0xFFFFFF))
                elif kind == "LIT":
                    rd, slot = arg  # type: ignore[misc]
                    lit_off = lit_base + slot * 4
                    delta = lit_off - (pc + 8)
                    u = 1 if delta >= 0 else 0
                    resolved_words.append(c | (1 << 26) | (1 << 24) | (u << 23) | (1 << 20) | (15 << 16) | (rd << 12) | (abs(delta) & 0xFFF))
                elif kind == "ADDR":
                    rd, lbl = arg  # type: ignore[misc]
                    slot = unique_addrs[lbl]
                    lit_off = lit_base + slot * 4
                    delta = lit_off - (pc + 8)
                    u = 1 if delta >= 0 else 0
                    resolved_words.append(c | (1 << 26) | (1 << 24) | (u << 23) | (1 << 20) | (15 << 16) | (rd << 12) | (abs(delta) & 0xFFF))

        rom = bytearray(self.code_start)
        # 0x00: ARM branch to 0xC0 (offset = (0xC0 - 0x08) >> 2 = 0x2E)
        struct.pack_into("<I", rom, 0x00, 0xEA00002E)
        rom[0xA0:0xAC] = self.title12
        rom[0xAC:0xB0] = self.gamecode4
        rom[0xB0:0xB2] = b"01"
        rom[0xB2] = 0x96
        chk = (-(sum(rom[0xA0:0xBD]) + 0x19)) & 0xFF
        rom[0xBD] = chk

        for w in resolved_words:
            rom.extend(struct.pack("<I", w & 0xFFFFFFFF))
        for lit in extra_lits:
            rom.extend(struct.pack("<I", lit & 0xFFFFFFFF))
        rom.extend(data_bytes)
        # Pad to 32 KB minimum for broad flashcart/emulator compatibility
        if len(rom) < 32768:
            rom.extend(b"\x00" * (32768 - len(rom)))
        return bytes(rom)


def emit_common_helpers(a: ArmAsm) -> None:
    """Shared GBA helpers: VSync, FillRect, DrawChar/DrawText, Beep SFX."""
    # wait_vblank(): wait for VCOUNT >= 160 then VCOUNT < 160
    a.label("wait_vblank")
    a.ldr_lit("r0", 0x04000006)
    a.label("wv_1")
    a.ldrh("r1", "r0")
    a.cmp("r1", 160)
    a.b("wv_1", "hs")
    a.label("wv_2")
    a.ldrh("r1", "r0")
    a.cmp("r1", 160)
    a.b("wv_2", "lo")
    a.bx()

    # fill_rect(r0=x, r1=y, r2=w, r3=h, r4=color555)
    a.label("fill_rect")
    a.push(["r5", "r6", "r7", "r8", "r9", "lr"])
    a.ldr_lit("r5", 0x06000000)
    a.mov("r6", 240)
    a.mov("r7", 0)  # dy
    a.label("fr_y")
    a.cmp("r7", "r3")
    a.b("fr_done", "ge")
    a.add("r8", "r1", "r7")  # cy = y + dy
    a.cmp("r8", 0)
    a.b("fr_next_y", "lt")
    a.cmp("r8", 160)
    a.b("fr_next_y", "ge")
    a.mul("r9", "r8", "r6")  # cy * 240
    a.add("r9", "r9", "r0")  # cy * 240 + x
    a.mov("r8", 0)  # dx
    a.label("fr_x")
    a.cmp("r8", "r2")
    a.b("fr_next_y", "ge")
    a.add("r12", "r0", "r8")
    a.cmp("r12", 0)
    a.b("fr_skip_x", "lt")
    a.cmp("r12", 240)
    a.b("fr_skip_x", "ge")
    a.add("r12", "r9", "r8")
    a.mov("r12", "r12", lsl=1)
    a.strh("r4", "r5", "r12")
    a.label("fr_skip_x")
    a.add("r8", "r8", 1)
    a.b("fr_x")
    a.label("fr_next_y")
    a.add("r7", "r7", 1)
    a.b("fr_y")
    a.label("fr_done")
    a.pop(["r5", "r6", "r7", "r8", "r9", "lr"])
    a.bx()

    # init_sound(): enable GBA PSG Master + Channel 1
    a.label("init_sound")
    a.ldr_lit("r0", 0x04000084)  # SOUNDCNT_X
    a.mov("r1", 0x80)
    a.strh("r1", "r0")
    a.ldr_lit("r0", 0x04000080)  # SOUNDCNT_L
    a.ldr_lit("r1", 0xFF77)
    a.strh("r1", "r0")
    a.ldr_lit("r0", 0x04000082)  # SOUNDCNT_H
    a.mov("r1", 0x02)
    a.strh("r1", "r0")
    a.bx()

    # play_beep(r0=freq_val 0..2047)
    a.label("play_beep")
    a.ldr_lit("r1", 0x04000060)  # SOUND1CNT_L
    a.mov("r2", 0x00)
    a.strh("r2", "r1")
    a.ldr_lit("r1", 0x04000062)  # SOUND1CNT_H (duty 50%, env vol 12, decay 2)
    a.ldr_lit("r2", 0xC280)
    a.strh("r2", "r1")
    a.ldr_lit("r1", 0x04000064)  # SOUND1CNT_X (trigger bit 15)
    a.ldr_lit("r2", 0x8000)
    a.orr("r2", "r2", "r0")
    a.strh("r2", "r1")
    a.bx()

    # draw_text(r0=x, r1=y, r2=ptr_null_term, r3=color555, r4=scale)
    a.label("draw_text")
    a.push(["r5", "r6", "r7", "r8", "r9", "r10", "r11", "lr"])
    a.mov("r5", "r0")  # cur_x
    a.mov("r6", "r1")  # y
    a.mov("r7", "r2")  # str ptr
    a.mov("r8", "r3")  # color
    a.mov("r9", "r4")  # scale
    a.ldr_addr("r10", "font_table")
    a.label("dt_loop")
    a.ldrb("r0", "r7")
    a.cmp("r0", 0)
    a.b("dt_done", "eq")
    a.add("r7", "r7", 1)
    # Lookup glyph mask (r0 = ascii) -> r11 = 15-bit glyph
    a.mov("r1", "r0", lsl=1)
    a.add("r1", "r10", "r1")
    a.ldrh("r11", "r1")
    # Draw 5 rows x 3 cols
    a.mov("r0", 0)  # row 0..4
    a.label("dt_row")
    a.cmp("r0", 5)
    a.b("dt_next_char", "ge")
    a.mov("r1", 0)  # col 0..2
    a.label("dt_col")
    a.cmp("r1", 3)
    a.b("dt_next_row", "ge")
    # bit_idx = (4 - row) * 3 + (2 - col)
    a.rsb("r2", "r0", 4)
    a.add("r3", "r2", "r2", lsl=1)  # (4-row)*3
    a.rsb("r2", "r1", 2)
    a.add("r3", "r3", "r2")
    a.mov("r2", 1)
    # shift 1 << r3 via loop or check bit
    a.mov("r4", "r11")
    a.label("dt_sh")
    a.cmp("r3", 0)
    a.b("dt_sh_done", "eq")
    a.mov("r4", "r4", lsr=1)
    a.sub("r3", "r3", 1)
    a.b("dt_sh")
    a.label("dt_sh_done")
    a.tst("r4", 1)
    a.b("dt_skip_px", "eq")
    a.push(["r0", "r1"])
    a.mul("r2", "r1", "r9")
    a.add("r2", "r5", "r2")  # px
    a.mul("r3", "r0", "r9")
    a.add("r3", "r6", "r3")  # py
    a.mov("r0", "r2")
    a.mov("r1", "r3")
    a.mov("r2", "r9")
    a.mov("r3", "r9")
    a.mov("r4", "r8")
    a.bl("fill_rect")
    a.pop(["r0", "r1"])
    a.label("dt_skip_px")
    a.add("r1", "r1", 1)
    a.b("dt_col")
    a.label("dt_next_row")
    a.add("r0", "r0", 1)
    a.b("dt_row")
    a.label("dt_next_char")
    a.add("r5", "r5", "r9", lsl=2)  # advance x by 4 * scale
    a.b("dt_loop")
    a.label("dt_done")
    a.pop(["r5", "r6", "r7", "r8", "r9", "r10", "r11", "lr"])
    a.bx()

    # Build 128-entry halfword lookup table for ASCII 0..127
    tbl = bytearray()
    for ch_code in range(128):
        glyph = FONT_3X5.get(chr(ch_code), 0)
        tbl.extend(struct.pack("<H", glyph))
    a.data("font_table", bytes(tbl))


# ============================================================================
# 1. NEON BREAKER (Brick Breaker Arcade)
# ============================================================================
def build_neon_breaker() -> bytes:
    a = ArmAsm("NEON BREAKER", "HNBE")
    a.ldr_lit("sp", 0x03007F00)
    # IWRAM State at 0x03000000:
    # +0: paddle_x (100)
    # +4: ball_x (118)
    # +8: ball_y (128)
    # +12: ball_vx (2)
    # +16: ball_vy (-2)
    # +20: launched (0/1)
    # +24: bricks_alive[24] (3 rows x 8 cols, 1 byte/word = 24 words at +32)
    a.ldr_lit("r0", 0x04000000)
    a.ldr_lit("r1", 0x0403)
    a.strh("r1", "r0")
    a.bl("init_sound")

    a.label("nb_reset")
    a.ldr_lit("r10", 0x03000000)
    a.mov("r0", 98)
    a.str_("r0", "r10", 0)   # paddle_x
    a.mov("r0", 118)
    a.str_("r0", "r10", 4)   # ball_x
    a.mov("r0", 136)
    a.str_("r0", "r10", 8)   # ball_y
    a.mov("r0", 2)
    a.str_("r0", "r10", 12)  # vx
    a.ldr_lit("r0", 0xFFFFFFFE)  # -2
    a.str_("r0", "r10", 16)  # vy
    a.mov("r0", 0)
    a.str_("r0", "r10", 20)  # launched
    a.mov("r0", 0)
    a.str_("r0", "r10", 24)  # bricks_broken
    # Enable all 24 bricks
    a.mov("r1", 1)
    a.mov("r2", 0)
    a.label("nb_init_b")
    a.cmp("r2", 24)
    a.b("nb_loop", "ge")
    a.mov("r3", "r2", lsl=2)
    a.add("r3", "r3", 32)
    a.add("r3", "r10", "r3")
    a.str_("r1", "r3", 0)
    a.add("r2", "r2", 1)
    a.b("nb_init_b")

    a.label("nb_loop")
    a.bl("wait_vblank")
    a.ldr_lit("r10", 0x03000000)

    # Clear playfield (dark navy)
    a.mov("r0", 0)
    a.mov("r1", 0)
    a.mov("r2", 240)
    a.mov("r3", 160)
    a.ldr_lit("r4", bgr555(1, 2, 5))
    a.bl("fill_rect")

    # Title bar
    a.mov("r0", 8)
    a.mov("r1", 6)
    a.ldr_addr("r2", "nb_title")
    a.ldr_lit("r3", bgr555(12, 26, 31))
    a.mov("r4", 2)
    a.bl("draw_text")

    # Read keys (0x04000130, active low)
    a.ldr_lit("r0", 0x04000130)
    a.ldrh("r11", "r0")

    # START (0x008) resets
    a.tst("r11", 0x008)
    a.b("nb_reset", "eq")

    # Paddle Left (0x020) / Right (0x010), speed 3 (or 5 with B=0x002)
    a.mov("r5", 3)
    a.tst("r11", 0x002)
    a.mov("r5", 5, cond="eq")

    a.ldr("r0", "r10", 0)
    a.tst("r11", 0x020)  # LEFT
    a.sub("r0", "r0", "r5", cond="eq")
    a.tst("r11", 0x010)  # RIGHT
    a.add("r0", "r0", "r5", cond="eq")
    a.cmp("r0", 4)
    a.mov("r0", 4, cond="lt")
    a.cmp("r0", 192)
    a.mov("r0", 192, cond="gt")
    a.str_("r0", "r10", 0)

    # A (0x001) launches ball
    a.ldr("r1", "r10", 20)
    a.cmp("r1", 0)
    a.b("nb_move_ball", "ne")
    a.add("r2", "r0", 20)
    a.str_("r2", "r10", 4)
    a.mov("r2", 136)
    a.str_("r2", "r10", 8)
    a.tst("r11", 0x001)
    a.b("nb_draw", "ne")
    a.mov("r1", 1)
    a.str_("r1", "r10", 20)
    a.ldr_lit("r0", 1400)
    a.bl("play_beep")
    a.b("nb_draw")

    a.label("nb_move_ball")
    a.ldr("r5", "r10", 4)   # bx
    a.ldr("r6", "r10", 8)   # by
    a.ldr("r7", "r10", 12)  # vx
    a.ldr("r8", "r10", 16)  # vy
    a.add("r5", "r5", "r7")
    a.add("r6", "r6", "r8")

    # Wall bounce X (4..232)
    a.cmp("r5", 4)
    a.b("nb_bx_hi", "ge")
    a.mov("r5", 4)
    a.rsb("r7", "r7", 0)
    a.label("nb_bx_hi")
    a.cmp("r5", 232)
    a.b("nb_by_top", "le")
    a.mov("r5", 232)
    a.rsb("r7", "r7", 0)

    # Top wall bounce (y=22)
    a.label("nb_by_top")
    a.cmp("r6", 22)
    a.b("nb_paddle_chk", "ge")
    a.mov("r6", 22)
    a.rsb("r8", "r8", 0)

    # Paddle bounce (y in 138..146, x in paddle_x-4 .. paddle_x+44)
    a.label("nb_paddle_chk")
    a.cmp("r8", 0)
    a.b("nb_miss_chk", "lt")
    a.cmp("r6", 138)
    a.b("nb_miss_chk", "lt")
    a.cmp("r6", 146)
    a.b("nb_miss_chk", "gt")
    a.ldr("r0", "r10", 0)  # px
    a.sub("r1", "r0", 4)
    a.cmp("r5", "r1")
    a.b("nb_miss_chk", "lt")
    a.add("r1", "r0", 44)
    a.cmp("r5", "r1")
    a.b("nb_miss_chk", "gt")
    a.mov("r6", 137)
    a.rsb("r8", "r8", 0)
    # Angle tweak based on hit offset
    a.add("r1", "r0", 16)
    a.cmp("r5", "r1")
    a.ldr_lit("r7", 0xFFFFFFFE, cond="lt")
    a.add("r1", "r0", 28)
    a.cmp("r5", "r1")
    a.mov("r7", 2, cond="gt")
    a.push(["r5", "r6", "r7", "r8"])
    a.ldr_lit("r0", 1100)
    a.bl("play_beep")
    a.pop(["r5", "r6", "r7", "r8"])

    # Bottom miss -> reset ball onto paddle
    a.label("nb_miss_chk")
    a.cmp("r6", 158)
    a.b("nb_brick_chk", "lt")
    a.mov("r0", 0)
    a.str_("r0", "r10", 20)
    a.ldr_lit("r0", 0xFFFFFFFE)
    a.str_("r0", "r10", 16)
    a.ldr_lit("r0", 400)
    a.bl("play_beep")
    a.b("nb_draw")

    # Brick collisions: 3 rows (y=26, 38, 50), 8 cols (x=12 + col*27, w=24, h=9)
    a.label("nb_brick_chk")
    a.mov("r9", 0)  # idx 0..23
    a.label("nb_bc_loop")
    a.cmp("r9", 24)
    a.b("nb_save_ball", "ge")
    a.mov("r0", "r9", lsl=2)
    a.add("r0", "r0", 32)
    a.add("r0", "r10", "r0")
    a.ldr("r1", "r0", 0)
    a.cmp("r1", 0)
    a.b("nb_bc_next", "eq")
    # row = idx >> 3, col = idx & 7
    a.mov("r2", "r9", lsr=3)
    a.and_("r3", "r9", 7)
    # bx0 = 12 + col*27
    a.mov("r4", 27)
    a.mul("r1", "r3", "r4")
    a.add("r1", "r1", 12)  # brick x
    # by0 = 26 + row*12
    a.mov("r4", 12)
    a.mul("r3", "r2", "r4")
    a.add("r2", "r3", 26)  # brick y
    # Check overlap: ball_x+5 >= bx0 && ball_x <= bx0+24 && ball_y+5 >= by0 && ball_y <= by0+9
    a.add("r3", "r5", 5)
    a.cmp("r3", "r1")
    a.b("nb_bc_next", "lt")
    a.add("r3", "r1", 24)
    a.cmp("r5", "r3")
    a.b("nb_bc_next", "gt")
    a.add("r3", "r6", 5)
    a.cmp("r3", "r2")
    a.b("nb_bc_next", "lt")
    a.add("r3", "r2", 9)
    a.cmp("r6", "r3")
    a.b("nb_bc_next", "gt")
    # Hit brick!
    a.mov("r3", 0)
    a.str_("r3", "r0", 0)
    a.rsb("r8", "r8", 0)
    a.ldr("r1", "r10", 24)
    a.add("r1", "r1", 1)
    a.str_("r1", "r10", 24)
    a.push(["r5", "r6", "r7", "r8", "r9"])
    a.ldr_lit("r0", 1600)
    a.bl("play_beep")
    a.pop(["r5", "r6", "r7", "r8", "r9"])
    a.b("nb_save_ball")
    a.label("nb_bc_next")
    a.add("r9", "r9", 1)
    a.b("nb_bc_loop")

    a.label("nb_save_ball")
    a.str_("r5", "r10", 4)
    a.str_("r6", "r10", 8)
    a.str_("r7", "r10", 12)
    a.str_("r8", "r10", 16)
    a.ldr("r0", "r10", 24)
    a.cmp("r0", 24)
    a.b("nb_reset", "ge")

    # Draw bricks, paddle, and ball
    a.label("nb_draw")
    a.mov("r9", 0)
    a.label("nb_db_loop")
    a.cmp("r9", 24)
    a.b("nb_draw_pad", "ge")
    a.mov("r0", "r9", lsl=2)
    a.add("r0", "r0", 32)
    a.add("r0", "r10", "r0")
    a.ldr("r1", "r0", 0)
    a.cmp("r1", 0)
    a.b("nb_db_next", "eq")
    a.mov("r5", "r9", lsr=3)   # row
    a.and_("r6", "r9", 7)      # col
    a.mov("r4", 27)
    a.mul("r0", "r6", "r4")
    a.add("r0", "r0", 12)
    a.mov("r4", 12)
    a.mul("r1", "r5", "r4")
    a.add("r1", "r1", 26)
    a.mov("r2", 24)
    a.mov("r3", 9)
    a.ldr_lit("r4", bgr555(31, 8, 18))
    a.cmp("r5", 1)
    a.ldr_lit("r4", bgr555(8, 25, 31), cond="eq")
    a.cmp("r5", 2)
    a.ldr_lit("r4", bgr555(10, 31, 18), cond="eq")
    a.push(["r9"])
    a.bl("fill_rect")
    a.pop(["r9"])
    a.label("nb_db_next")
    a.add("r9", "r9", 1)
    a.b("nb_db_loop")

    a.label("nb_draw_pad")
    a.ldr("r0", "r10", 0)
    a.mov("r1", 142)
    a.mov("r2", 44)
    a.mov("r3", 6)
    a.ldr_lit("r4", bgr555(28, 30, 31))
    a.bl("fill_rect")

    a.ldr("r0", "r10", 4)
    a.ldr("r1", "r10", 8)
    a.mov("r2", 5)
    a.mov("r3", 5)
    a.ldr_lit("r4", bgr555(31, 29, 8))
    a.bl("fill_rect")

    a.b("nb_loop")

    a.data("nb_title", b"NEON BREAKER  A:LAUNCH\x00")
    emit_common_helpers(a)
    return a.build()


# ============================================================================
# 2. STAR RUNNER (60 FPS Space Meteor Dodger)
# ============================================================================
def build_star_runner() -> bytes:
    a = ArmAsm("STAR RUNNER ", "HSRE")
    a.ldr_lit("sp", 0x03007F00)
    # IWRAM 0x03000000:
    # +0: ship_x (28)
    # +4: ship_y (76)
    # +8: tick (0)
    # +12: rng (0x13579BDF)
    # +16: hits (0)
    # +32 + i*16: 6 meteors (x, y, speed, color_idx)
    a.ldr_lit("r0", 0x04000000)
    a.ldr_lit("r1", 0x0403)
    a.strh("r1", "r0")
    a.bl("init_sound")

    a.label("sr_reset")
    a.ldr_lit("r10", 0x03000000)
    a.mov("r0", 28)
    a.str_("r0", "r10", 0)
    a.mov("r0", 76)
    a.str_("r0", "r10", 4)
    a.mov("r0", 0)
    a.str_("r0", "r10", 8)
    a.ldr_lit("r0", 0x13579BDF)
    a.str_("r0", "r10", 12)
    a.mov("r0", 0)
    a.str_("r0", "r10", 16)

    a.mov("r9", 0)
    a.label("sr_init_m")
    a.cmp("r9", 6)
    a.b("sr_loop", "ge")
    a.mov("r0", "r9", lsl=4)
    a.add("r0", "r0", 32)
    a.add("r0", "r10", "r0")
    a.mov("r1", 40)
    a.mul("r2", "r9", "r1")
    a.add("r2", "r2", 220)
    a.str_("r2", "r0", 0)   # x
    a.mov("r1", 21)
    a.mul("r2", "r9", "r1")
    a.add("r2", "r2", 24)
    a.str_("r2", "r0", 4)   # y
    a.and_("r1", "r9", 1)
    a.add("r1", "r1", 2)
    a.str_("r1", "r0", 8)   # speed (2 or 3)
    a.add("r9", "r9", 1)
    a.b("sr_init_m")

    a.label("sr_loop")
    a.bl("wait_vblank")
    a.ldr_lit("r10", 0x03000000)

    # Clear space backdrop
    a.mov("r0", 0)
    a.mov("r1", 0)
    a.mov("r2", 240)
    a.mov("r3", 160)
    a.ldr_lit("r4", bgr555(1, 1, 4))
    a.bl("fill_rect")

    # Scrolling starfield dots (8 stars)
    a.ldr("r5", "r10", 8)
    a.add("r5", "r5", 1)
    a.str_("r5", "r10", 8)
    a.mov("r6", 0)
    a.label("sr_stars")
    a.cmp("r6", 8)
    a.b("sr_hud", "ge")
    a.mov("r1", 31)
    a.mul("r2", "r6", "r1")
    a.add("r0", "r2", "r5", lsl=1)
    a.and_("r0", "r0", 0xFF)
    a.rsb("r0", "r0", 245)
    a.cmp("r0", 0)
    a.add("r0", "r0", 240, cond="lt")
    a.mov("r1", 17)
    a.mul("r2", "r6", "r1")
    a.add("r1", "r2", 22)
    a.mov("r2", 2)
    a.mov("r3", 2)
    a.ldr_lit("r4", bgr555(18, 22, 31))
    a.push(["r5", "r6"])
    a.bl("fill_rect")
    a.pop(["r5", "r6"])
    a.add("r6", "r6", 1)
    a.b("sr_stars")

    a.label("sr_hud")
    a.mov("r0", 8)
    a.mov("r1", 6)
    a.ldr_addr("r2", "sr_title")
    a.ldr_lit("r3", bgr555(15, 28, 31))
    a.mov("r4", 2)
    a.bl("draw_text")

    # Controls
    a.ldr_lit("r0", 0x04000130)
    a.ldrh("r11", "r0")
    a.tst("r11", 0x008)  # START reset
    a.b("sr_reset", "eq")

    a.mov("r5", 2)
    a.tst("r11", 0x001)  # A boost
    a.mov("r5", 4, cond="eq")

    a.ldr("r0", "r10", 0)
    a.ldr("r1", "r10", 4)
    a.tst("r11", 0x020)  # LEFT
    a.sub("r0", "r0", "r5", cond="eq")
    a.tst("r11", 0x010)  # RIGHT
    a.add("r0", "r0", "r5", cond="eq")
    a.tst("r11", 0x040)  # UP
    a.sub("r1", "r1", "r5", cond="eq")
    a.tst("r11", 0x080)  # DOWN
    a.add("r1", "r1", "r5", cond="eq")
    a.cmp("r0", 4)
    a.mov("r0", 4, cond="lt")
    a.cmp("r0", 220)
    a.mov("r0", 220, cond="gt")
    a.cmp("r1", 22)
    a.mov("r1", 22, cond="lt")
    a.cmp("r1", 144)
    a.mov("r1", 144, cond="gt")
    a.str_("r0", "r10", 0)
    a.str_("r1", "r10", 4)

    # Update & draw 6 meteors
    a.mov("r9", 0)
    a.label("sr_m_loop")
    a.cmp("r9", 6)
    a.b("sr_draw_ship", "ge")
    a.mov("r5", "r9", lsl=4)
    a.add("r5", "r5", 32)
    a.add("r5", "r10", "r5")
    a.ldr("r6", "r5", 0)  # mx
    a.ldr("r7", "r5", 4)  # my
    a.ldr("r8", "r5", 8)  # spd
    a.sub("r6", "r6", "r8")
    a.cmp("r6", 0)
    a.b("sr_m_keep", "ge")
    # Respawn meteor on right using simple LCG rng
    a.mov("r6", 244)
    a.ldr("r0", "r10", 12)
    a.ldr_lit("r1", 1103515245)
    a.mul("r2", "r0", "r1")
    a.ldr_lit("r1", 12345)
    a.add("r2", "r2", "r1")
    a.str_("r2", "r10", 12)
    a.mov("r0", "r2", lsr=16)
    a.and_("r0", "r0", 0x7F)
    a.add("r7", "r0", 22)
    a.cmp("r7", 146)
    a.sub("r7", "r7", 40, cond="gt")
    a.str_("r7", "r5", 4)
    a.label("sr_m_keep")
    a.str_("r6", "r5", 0)

    # Collision check with ship (14x10) vs meteor (10x10)
    a.ldr("r0", "r10", 0)  # sx
    a.ldr("r1", "r10", 4)  # sy
    a.add("r2", "r0", 13)
    a.cmp("r2", "r6")
    a.b("sr_m_draw", "lt")
    a.add("r2", "r6", 9)
    a.cmp("r0", "r2")
    a.b("sr_m_draw", "gt")
    a.add("r2", "r1", 9)
    a.cmp("r2", "r7")
    a.b("sr_m_draw", "lt")
    a.add("r2", "r7", 9)
    a.cmp("r1", "r2")
    a.b("sr_m_draw", "gt")
    # Hit: push meteor off-screen and beep low
    a.mov("r6", 260)
    a.str_("r6", "r5", 0)
    a.ldr_lit("r0", 520)
    a.bl("play_beep")

    a.label("sr_m_draw")
    a.mov("r0", "r6")
    a.mov("r1", "r7")
    a.mov("r2", 10)
    a.mov("r3", 10)
    a.ldr_lit("r4", bgr555(31, 10, 14))
    a.push(["r9"])
    a.bl("fill_rect")
    a.pop(["r9"])
    a.add("r9", "r9", 1)
    a.b("sr_m_loop")

    # Draw ship + thruster flame
    a.label("sr_draw_ship")
    a.ldr("r0", "r10", 0)
    a.ldr("r1", "r10", 4)
    a.mov("r2", 14)
    a.mov("r3", 10)
    a.ldr_lit("r4", bgr555(8, 28, 31))
    a.bl("fill_rect")

    a.ldr("r0", "r10", 0)
    a.sub("r0", "r0", 4)
    a.ldr("r1", "r10", 4)
    a.add("r1", "r1", 3)
    a.mov("r2", 4)
    a.mov("r3", 4)
    a.ldr_lit("r4", bgr555(31, 24, 6))
    a.bl("fill_rect")

    a.b("sr_loop")
    a.data("sr_title", b"STAR RUNNER  A:BOOST\x00")
    emit_common_helpers(a)
    return a.build()


# ============================================================================
# 3. GBA PAD TESTER (Interactive Button + Color Bar Showcase)
# ============================================================================
def build_pad_tester() -> bytes:
    a = ArmAsm("PAD TESTER  ", "HPTE")
    a.ldr_lit("sp", 0x03007F00)
    a.ldr_lit("r0", 0x04000000)
    a.ldr_lit("r1", 0x0403)
    a.strh("r1", "r0")
    a.bl("init_sound")

    # IWRAM +0: prev_keys
    a.ldr_lit("r10", 0x03000000)
    a.ldr_lit("r0", 0x3FF)
    a.str_("r0", "r10", 0)

    a.label("pt_loop")
    a.bl("wait_vblank")
    a.ldr_lit("r10", 0x03000000)

    # Background
    a.mov("r0", 0)
    a.mov("r1", 0)
    a.mov("r2", 240)
    a.mov("r3", 160)
    a.ldr_lit("r4", bgr555(2, 3, 7))
    a.bl("fill_rect")

    a.mov("r0", 16)
    a.mov("r1", 10)
    a.ldr_addr("r2", "pt_title")
    a.ldr_lit("r3", bgr555(26, 29, 31))
    a.mov("r4", 2)
    a.bl("draw_text")

    a.ldr_lit("r0", 0x04000130)
    a.ldrh("r11", "r0")

    # Play chime on any newly pressed key
    a.ldr("r0", "r10", 0)
    a.eor("r1", "r0", "r11")
    a.and_("r1", "r1", "r0")  # bits that transitioned 1->0 (pressed)
    a.str_("r11", "r10", 0)
    a.cmp("r1", 0)
    a.b("pt_btns", "eq")
    a.ldr_lit("r0", 1320)
    a.bl("play_beep")

    # Draw 10 interactive button pads: (bit, x, y, w, h, color)
    a.label("pt_btns")
    buttons = [
        (0x200, 18, 34, 48, 16, bgr555(10, 22, 31)),   # L
        (0x100, 174, 34, 48, 16, bgr555(10, 22, 31)),  # R
        (0x040, 42, 64, 20, 20, bgr555(14, 28, 31)),   # UP
        (0x080, 42, 108, 20, 20, bgr555(14, 28, 31)),  # DOWN
        (0x020, 20, 86, 20, 20, bgr555(14, 28, 31)),   # LEFT
        (0x010, 64, 86, 20, 20, bgr555(14, 28, 31)),   # RIGHT
        (0x004, 94, 118, 22, 14, bgr555(22, 22, 26)),  # SELECT
        (0x008, 124, 118, 22, 14, bgr555(22, 22, 26)), # START
        (0x002, 162, 92, 24, 24, bgr555(31, 12, 22)),  # B
        (0x001, 196, 76, 24, 24, bgr555(10, 28, 31)),  # A
    ]
    for bit, bx, by, bw, bh, on_col in buttons:
        a.mov("r0", bx)
        a.mov("r1", by)
        a.mov("r2", bw)
        a.mov("r3", bh)
        a.ldr_lit("r4", bgr555(6, 8, 14))
        a.tst("r11", bit)
        a.ldr_lit("r4", on_col, cond="eq")
        a.bl("fill_rect")

    a.mov("r0", 30)
    a.mov("r1", 142)
    a.ldr_addr("r2", "pt_hint")
    a.ldr_lit("r3", bgr555(16, 20, 28))
    a.mov("r4", 1)
    a.bl("draw_text")

    a.b("pt_loop")
    a.data("pt_title", b"GBA PAD TESTER\x00")
    a.data("pt_hint", b"PRESS ANY KEY ON PHONE OR KEYBOARD\x00")
    emit_common_helpers(a)
    return a.build()


def main() -> None:
    out = Path("static/homebrew")
    out.mkdir(parents=True, exist_ok=True)
    roms = {
        "neon_breaker.gba": build_neon_breaker(),
        "star_runner.gba": build_star_runner(),
        "pad_tester.gba": build_pad_tester(),
    }
    for name, data in roms.items():
        path = out / name
        path.write_bytes(data)
        print(f"Built {path} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
