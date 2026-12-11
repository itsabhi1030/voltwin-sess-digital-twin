"""
report_exporter.py - Formatted Excel (.xlsx) & Full-Color PDF Report Generator
===============================================================================
Generates:
  1. Styled Excel workbook (.xlsx) via XlsxWriter with bold colored headers,
     auto-fitted column widths (zero ### or truncation), readable formats,
     and a Summary & Outages sheet.
  2. Multi-page A4 full-color PDF report via Matplotlib + ReportLab with
     exact margins, padded KPI cards, embedded 2x2 time-series charts with
     offline gap shading, offline intervals table, and neatly formatted readings.
"""

import io
import time
from datetime import datetime
from typing import Any, Dict, List

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

import xlsxwriter
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import (
    Image,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


def _fmt_duration(ms: int) -> str:
    sec = max(0, round(ms / 1000))
    d, rem = divmod(sec, 86400)
    h, rem = divmod(rem, 3600)
    m, s = divmod(rem, 60)
    if d > 0:
        return f"{d}d {h}h {m}m"
    if h > 0:
        return f"{h}h {m}m"
    if m > 0:
        return f"{m}m {s}s"
    return f"{s}s"


def build_excel_bytes(history_payload: Dict[str, Any], topology: str = "3S") -> bytes:
    """Builds a neatly formatted multi-sheet .xlsx workbook."""
    output = io.BytesIO()
    wb = xlsxwriter.Workbook(output, {"in_memory": True})

    # Shared styles
    title_fmt = wb.add_format({
        "bold": True, "font_size": 14, "font_color": "#FFFFFF",
        "bg_color": "#064E3B", "align": "left", "valign": "vcenter",
    })
    header_fmt = wb.add_format({
        "bold": True, "font_size": 11, "font_color": "#FFFFFF",
        "bg_color": "#065F46", "border": 1, "border_color": "#047857",
        "align": "center", "valign": "vcenter", "text_wrap": False,
    })

    def make_cell(bg: str, num_fmt: str = "", align: str = "right", bold: bool = False, color: str = "#0F172A"):
        props: Dict[str, Any] = {
            "bg_color": bg, "font_color": color, "font_size": 10,
            "border": 1, "border_color": "#CBD5E1", "valign": "vcenter",
            "align": align, "bold": bold,
        }
        if num_fmt:
            props["num_format"] = num_fmt
        return wb.add_format(props)

    rows_chrono = list(reversed(history_payload.get("tableRows", [])))
    # If tableRows was capped, export full rows passed or tableRows
    rows_data = history_payload.get("exportRows") or rows_chrono

    # -------------------------------------------------------------------------
    # Sheet 1: Telemetry Data
    # -------------------------------------------------------------------------
    ws = wb.add_worksheet("Telemetry Data")
    ws.freeze_panes(1, 0)
    ws.set_row(0, 26)

    headers = [
        "Date & Time",
        "Voltage (V)",
        "Current (mA)",
        "Charge SoC (%)",
        "Power (W)",
        "Ambient Temp (°C)",
        "Probe Temp (°C)",
        "Humidity (%)",
        "Pressure (hPa)",
        "Solar Light (Lux)",
        "State",
        "Sensor Status",
    ]
    for col_idx, h in enumerate(headers):
        ws.write(0, col_idx, h, header_fmt)

    # Pre-create zebra styles to keep workbook lightweight
    styles = {}
    for bg_key, bg_hex in [("even", "#FFFFFF"), ("odd", "#F0FDF4")]:
        styles[bg_key] = {
            "text": make_cell(bg_hex, align="center"),
            "left": make_cell(bg_hex, align="left"),
            "v": make_cell(bg_hex, "0.00"),
            "i": make_cell(bg_hex, "0.0"),
            "soc": make_cell(bg_hex, "0"),
            "w": make_cell(bg_hex, "0.000"),
            "t": make_cell(bg_hex, "0.0"),
            "p": make_cell(bg_hex, "0.0"),
            "lux": make_cell(bg_hex, "0"),
        }

    state_formats = {
        "Discharging": make_cell("#FEF3C7", align="center", bold=True, color="#92400E"),
        "Charging": make_cell("#D1FAE5", align="center", bold=True, color="#065F46"),
        "Idle": make_cell("#F1F5F9", align="center", bold=False, color="#334155"),
    }

    col_widths = [len(h) + 5 for h in headers]

    for idx, r in enumerate(rows_data):
        row_num = idx + 1
        ws.set_row(row_num, 19)
        s = styles["even" if idx % 2 == 0 else "odd"]

        dt_str = r.get("dateStr") or r.get("timeStr", "")
        v_val = float(r.get("voltage", 0.0))
        i_raw = float(r.get("currentMa", 0.0))
        i_val = 0.0 if abs(i_raw) < 1.0 else i_raw
        soc_val = float(r.get("soc", 0.0))
        w_val = float(r.get("powerW", 0.0))
        t_amb = float(r.get("temperature", 0.0))
        t_probe = r.get("batteryTemp")
        rh_val = float(r.get("humidity", 0.0))
        p_val = float(r.get("pressure", 0.0))
        lux_val = float(r.get("lux", 0.0))
        dir_str = r.get("currentDirection", "Idle")
        tags_str = r.get("statusTags") or "OK"

        ws.write_string(row_num, 0, dt_str, s["text"])
        ws.write_number(row_num, 1, v_val, s["v"])
        ws.write_number(row_num, 2, i_val, s["i"])
        ws.write_number(row_num, 3, soc_val, s["soc"])
        ws.write_number(row_num, 4, w_val, s["w"])
        ws.write_number(row_num, 5, t_amb, s["t"])
        if t_probe is not None:
            ws.write_number(row_num, 6, float(t_probe), s["t"])
        else:
            ws.write_string(row_num, 6, "--", s["text"])
        ws.write_number(row_num, 7, rh_val, s["t"])
        ws.write_number(row_num, 8, p_val, s["p"])
        ws.write_number(row_num, 9, lux_val, s["lux"])
        ws.write_string(row_num, 10, dir_str, state_formats.get(dir_str, s["text"]))
        ws.write_string(row_num, 11, tags_str, s["left"])

        # Track widest string lengths so zero columns truncate
        col_widths[0] = max(col_widths[0], len(dt_str) + 4)
        col_widths[10] = max(col_widths[10], len(dir_str) + 4)
        col_widths[11] = max(col_widths[11], len(tags_str) + 4)

    for c_idx, width in enumerate(col_widths):
        ws.set_column(c_idx, c_idx, min(width, 42))

    if rows_data:
        ws.autofilter(0, 0, len(rows_data), len(headers) - 1)

    # -------------------------------------------------------------------------
    # Sheet 2: Summary & Outages
    # -------------------------------------------------------------------------
    ws_sum = wb.add_worksheet("Summary & Outages")
    ws_sum.merge_range("A1:D1", f"VolTwin | SESS ({topology}) — Telemetry Summary & Outages", title_fmt)
    ws_sum.set_row(0, 30)

    summary = history_payload.get("summary", {})
    start_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(history_payload["startMs"] / 1000.0))
    end_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(history_payload["endMs"] / 1000.0))

    kv_rows = [
        ("Selected Window", f"{start_str}  ->  {end_str}"),
        ("Pack Topology", f"{topology} Li-ion SESS"),
        ("Samples in Window", str(summary.get("sampleCount", 0))),
        ("Online Time", _fmt_duration(summary.get("onlineMs", 0))),
        ("Offline Time", _fmt_duration(summary.get("offlineMs", 0))),
        ("Uptime (%)", f"{summary.get('uptimePct', 0.0):.1f}%"),
        ("Offline Intervals", str(summary.get("outageCount", 0))),
        ("Voltage Min / Avg / Max", f"{summary.get('voltageMin') or '--'} / {summary.get('voltageAvg') or '--'} / {summary.get('voltageMax') or '--'} V"),
        ("Ambient Temp Range", f"{summary.get('ambientTempMin') or '--'} to {summary.get('ambientTempMax') or '--'} °C"),
        ("Probe Temp Range", f"{summary.get('surfaceTempMin') or '--'} to {summary.get('surfaceTempMax') or '--'} °C"),
    ]

    lbl_fmt = make_cell("#ECFDF5", align="left", bold=True, color="#065F46")
    val_fmt = make_cell("#FFFFFF", align="left")
    for idx, (k, v) in enumerate(kv_rows, start=2):
        ws_sum.set_row(idx, 20)
        ws_sum.write(idx, 0, k, lbl_fmt)
        ws_sum.write(idx, 1, v, val_fmt)

    gaps = history_payload.get("gaps", [])
    gap_start_row = 2 + len(kv_rows) + 2
    ws_sum.write(gap_start_row - 1, 0, "Detected Offline Intervals (>30s)", header_fmt)
    ws_sum.write(gap_start_row - 1, 1, "Offline Start", header_fmt)
    ws_sum.write(gap_start_row - 1, 2, "Offline End", header_fmt)
    ws_sum.write(gap_start_row - 1, 3, "Duration", header_fmt)
    ws_sum.set_row(gap_start_row - 1, 24)

    for g_idx, g in enumerate(gaps):
        r_i = gap_start_row + g_idx
        ws_sum.set_row(r_i, 19)
        ws_sum.write(r_i, 0, f"Outage #{g_idx + 1}", styles["even"]["left"])
        ws_sum.write(r_i, 1, g.get("startStr", ""), styles["even"]["text"])
        ws_sum.write(r_i, 2, g.get("endStr", ""), styles["even"]["text"])
        ws_sum.write(r_i, 3, _fmt_duration(g.get("durationMs", 0)), styles["even"]["text"])

    ws_sum.set_column(0, 0, 28)
    ws_sum.set_column(1, 2, 24)
    ws_sum.set_column(3, 3, 18)

    wb.close()
    return output.getvalue()


def _render_charts_png(
    chart_points: List[Dict[str, Any]],
    gaps: List[Dict[str, Any]],
    start_ms: int,
    end_ms: int,
    pack_config: Dict[str, Any],
) -> bytes:
    """Renders a crisp 2x2 full-color Matplotlib figure preserving dashboard colors & gaps."""
    fig, axes = plt.subplots(2, 2, figsize=(7.6, 4.6), dpi=220)
    fig.patch.set_facecolor("#06130E")
    plt.subplots_adjust(left=0.09, right=0.97, top=0.90, bottom=0.14, wspace=0.22, hspace=0.38)

    start_dt = datetime.fromtimestamp(start_ms / 1000.0)
    end_dt = datetime.fromtimestamp(end_ms / 1000.0)

    # Split points into contiguous online segments (>30s breaks line)
    segments: List[List[Dict[str, Any]]] = []
    if chart_points:
        curr = [chart_points[0]]
        for pt_item in chart_points[1:]:
            if pt_item["timestamp"] - curr[-1]["timestamp"] > 30_000:
                segments.append(curr)
                curr = [pt_item]
            else:
                curr.append(pt_item)
        segments.append(curr)

    panels = [
        (axes[0, 0], "Terminal Voltage (V)", "Voltage (V)", "#06B6D4", "voltage", (pack_config.get("cutoffVoltageV", 3.0), pack_config.get("maxVoltageV", 4.2))),
        (axes[0, 1], "State of Charge (%)", "SoC (%)", "#10B981", "soc", (0, 100)),
        (axes[1, 0], "Thermal Trend (°C)", "Temp (°C)", "#F43F5E", "thermal", None),
        (axes[1, 1], "Pack Current (mA)", "Current (mA)", "#F59E0B", "current", None),
    ]

    span_sec = (end_ms - start_ms) / 1000.0
    date_fmt = mdates.DateFormatter("%b %d %H:%M" if span_sec > 18 * 3600 else "%H:%M:%S")

    for ax, title, ylabel, color, key, ylim in panels:
        ax.set_facecolor("#0B1C15")
        ax.set_title(title, color=color, fontsize=9, fontweight="bold", loc="left", pad=6)
        ax.set_ylabel(ylabel, color="#94A3B8", fontsize=7.5)
        ax.tick_params(colors="#94A3B8", labelsize=7)
        ax.grid(True, linestyle="--", linewidth=0.5, color="#134E3A", alpha=0.7)
        for spine in ax.spines.values():
            spine.set_color("#134E3A")

        ax.set_xlim(start_dt, end_dt)
        ax.xaxis.set_major_formatter(date_fmt)
        ax.xaxis.set_major_locator(mdates.AutoDateLocator(minticks=3, maxticks=4))

        # Shade offline intervals
        for g in gaps:
            gs = datetime.fromtimestamp(max(start_ms, g["startMs"]) / 1000.0)
            ge = datetime.fromtimestamp(min(end_ms, g["endMs"]) / 1000.0)
            if ge > gs:
                ax.axvspan(gs, ge, color="#F43F5E", alpha=0.12, lw=0)

        if key == "thermal":
            for seg in segments:
                xs = [datetime.fromtimestamp(p["timestamp"] / 1000.0) for p in seg]
                amb = [p["temperature"] for p in seg]
                ax.plot(xs, amb, color="#FB923C", linestyle="--", linewidth=1.4, label="Ambient" if seg is segments[0] else None)
                if any(p.get("batteryTemp") is not None for p in seg):
                    surf = [p["batteryTemp"] if p.get("batteryTemp") is not None else p["temperature"] for p in seg]
                    ax.plot(xs, surf, color="#F43F5E", linewidth=1.8, label="Probe" if seg is segments[0] else None)
            if segments:
                leg = ax.legend(loc="upper right", fontsize=6.5, frameon=True, facecolor="#06130E", edgecolor="#134E3A", labelcolor="#F1F5F9")
                leg.get_frame().set_alpha(0.85)
        else:
            for seg in segments:
                xs = [datetime.fromtimestamp(p["timestamp"] / 1000.0) for p in seg]
                if key == "current":
                    ys = [0.0 if abs(p["currentMa"]) < 1.0 else p["currentMa"] for p in seg]
                else:
                    ys = [p[key] for p in seg]
                ax.plot(xs, ys, color=color, linewidth=1.8)
                if len(xs) > 1:
                    baseline = ylim[0] if ylim else min(ys)
                    ax.fill_between(xs, ys, baseline, color=color, alpha=0.14)

        if ylim:
            ax.set_ylim(ylim[0], ylim[1])

    buf = io.BytesIO()
    fig.savefig(buf, format="png", facecolor=fig.get_facecolor())
    plt.close(fig)
    return buf.getvalue()


def build_pdf_report_bytes(
    history_payload: Dict[str, Any],
    pack_config: Dict[str, Any],
    topology: str = "3S",
) -> bytes:
    """Generates a multi-page A4 full-color PDF report with charts, stats, outages & readings table."""
    buf = io.BytesIO()
    margin = 36
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=margin,
        rightMargin=margin,
        topMargin=margin,
        bottomMargin=40,
        title="VolTwin SESS Telemetry Report",
    )
    content_width = A4[0] - 2 * margin  # 523.27 pt

    base_styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "ReportTitle",
        parent=base_styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=15,
        textColor=colors.white,
        leading=19,
        spaceAfter=2,
    )
    sub_style = ParagraphStyle(
        "ReportSub",
        parent=base_styles["Normal"],
        fontName="Helvetica",
        fontSize=8.5,
        textColor=colors.HexColor("#D1FAE5"),
        leading=11,
    )
    sec_style = ParagraphStyle(
        "SectionTitle",
        parent=base_styles["Heading2"],
        fontName="Helvetica-Bold",
        fontSize=10.5,
        textColor=colors.HexColor("#064E3B"),
        spaceBefore=10,
        spaceAfter=5,
    )
    note_style = ParagraphStyle(
        "NoteText",
        parent=base_styles["Normal"],
        fontName="Helvetica",
        fontSize=8,
        textColor=colors.HexColor("#475569"),
        spaceAfter=4,
    )

    story: List[Any] = []
    start_ms = history_payload["startMs"]
    end_ms = history_payload["endMs"]
    start_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(start_ms / 1000.0))
    end_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(end_ms / 1000.0))
    gen_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime())

    # 1. Header Banner
    banner = Table(
        [[
            Paragraph("VolTwin | SESS - Solar Energy Storage System Report", title_style),
        ], [
            Paragraph(f"Window: {start_str} to {end_str}  |  Pack: {topology} Li-ion  |  Generated: {gen_str}", sub_style),
        ]],
        colWidths=[content_width],
    )
    banner.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#064E3B")),
        ("TOPPADDING", (0, 0), (-1, 0), 10),
        ("BOTTOMPADDING", (0, 1), (-1, 1), 10),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("ROUNDEDCORNERS", [6, 6, 6, 6]),
    ]))
    story.append(banner)
    story.append(Spacer(1, 10))

    # 2. Executive KPI Summary Grid
    summary = history_payload.get("summary", {})
    kpi_cell = ParagraphStyle("KpiCell", fontName="Helvetica", fontSize=8, leading=11, textColor=colors.HexColor("#0F172A"))
    kpi_data = [[
        Paragraph(f"<b>ONLINE TIME</b><br/>{_fmt_duration(summary.get('onlineMs', 0))}<br/><font color='#047857'>{summary.get('uptimePct', 0):.1f}% uptime</font>", kpi_cell),
        Paragraph(f"<b>OFFLINE TIME</b><br/>{_fmt_duration(summary.get('offlineMs', 0))}<br/><font color='#BE123C'>{summary.get('outageCount', 0)} outages</font>", kpi_cell),
        Paragraph(f"<b>SAMPLES</b><br/>{summary.get('sampleCount', 0):,}<br/>Avg {summary.get('currentAvgMa') or '--'} mA", kpi_cell),
        Paragraph(f"<b>VOLTAGE</b><br/>Avg {summary.get('voltageAvg') or '--'} V<br/>{summary.get('voltageMin') or '--'}–{summary.get('voltageMax') or '--'} V", kpi_cell),
        Paragraph(f"<b>THERMAL</b><br/>Amb: {summary.get('ambientTempMin') or '--'}–{summary.get('ambientTempMax') or '--'} °C<br/>Probe: {summary.get('surfaceTempMin') or '--'}–{summary.get('surfaceTempMax') or '--'} °C", kpi_cell),
    ]]
    kpi_tbl = Table(kpi_data, colWidths=[content_width / 5.0] * 5)
    kpi_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#ECFDF5")),
        ("BOX", (0, 0), (-1, -1), 0.75, colors.HexColor("#A7F3D0")),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#A7F3D0")),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story.append(kpi_tbl)

    # 3. Embedded Full-Color Telemetry Graphs
    story.append(Paragraph("Telemetry Waveforms & Offline Intervals", sec_style))
    chart_png = _render_charts_png(
        chart_points=history_payload.get("chartPoints", []),
        gaps=history_payload.get("gaps", []),
        start_ms=start_ms,
        end_ms=end_ms,
        pack_config=pack_config,
    )
    img_h = content_width * (4.6 / 7.6)
    story.append(Image(io.BytesIO(chart_png), width=content_width, height=img_h))

    # 4. Offline Intervals Table (if any)
    gaps = history_payload.get("gaps", [])
    if gaps:
        story.append(Paragraph(f"Detected Offline Intervals ({len(gaps)})", sec_style))
        gap_rows = [["#", "Offline Start", "Offline End", "Duration"]]
        for i, g in enumerate(gaps[:15], start=1):
            gap_rows.append([str(i), g["startStr"], g["endStr"], _fmt_duration(g["durationMs"])])
        gap_tbl = Table(gap_rows, colWidths=[28, 175, 175, content_width - 378], repeatRows=1)
        gap_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#9F1239")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#FFF1F2")]),
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#FECDD3")),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(gap_tbl)

    # 5. Formatted Telemetry Readings Table
    all_rows = history_payload.get("exportRows") or list(reversed(history_payload.get("tableRows", [])))
    max_pdf_rows = 250
    if len(all_rows) > max_pdf_rows:
        step = (len(all_rows) - 1) / (max_pdf_rows - 1)
        sampled_rows = [all_rows[round(i * step)] for i in range(max_pdf_rows)]
        table_note = f"Showing {len(sampled_rows)} evenly-sampled readings out of {len(all_rows):,} total in this window (download Excel .xlsx for every raw frame)."
    else:
        sampled_rows = all_rows
        table_note = f"Showing all {len(sampled_rows):,} recorded readings in chronological order."

    story.append(Paragraph("Recorded Sensor Telemetry Table", sec_style))
    story.append(Paragraph(table_note, note_style))

    tbl_data = [[
        "Date & Time", "V", "mA", "SoC", "W", "Amb °C", "Probe °C", "RH %", "hPa", "Lux", "State"
    ]]
    for r in sampled_rows:
        i_val = 0.0 if abs(float(r.get("currentMa", 0.0))) < 1.0 else float(r.get("currentMa", 0.0))
        t_probe = f"{float(r['batteryTemp']):.1f}" if r.get("batteryTemp") is not None else "--"
        tbl_data.append([
            r.get("dateStr") or r.get("timeStr", ""),
            f"{float(r.get('voltage', 0.0)):.2f}",
            f"{i_val:.1f}",
            f"{float(r.get('soc', 0.0)):.0f}%",
            f"{float(r.get('powerW', 0.0)):.2f}",
            f"{float(r.get('temperature', 0.0)):.1f}",
            t_probe,
            f"{float(r.get('humidity', 0.0)):.1f}",
            f"{round(float(r.get('pressure', 0.0)))}",
            f"{round(float(r.get('lux', 0.0)))}",
            r.get("currentDirection", "Idle"),
        ])

    # Column widths summing cleanly to 523.27 pt
    col_w = [96, 36, 40, 34, 36, 44, 46, 38, 36, 36, content_width - 442]
    data_tbl = Table(tbl_data, colWidths=col_w, repeatRows=1)
    data_style = TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#065F46")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 7.5),
        ("FONTSIZE", (0, 1), (-1, -1), 7.2),
        ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
        ("ALIGN", (0, 0), (0, -1), "LEFT"),
        ("ALIGN", (1, 0), (-2, -1), "RIGHT"),
        ("ALIGN", (-1, 0), (-1, -1), "CENTER"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F0FDF4")]),
        ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#CBD5E1")),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
    ])
    for r_i, row_vals in enumerate(tbl_data[1:], start=1):
        st_lbl = row_vals[-1]
        if st_lbl == "Discharging":
            data_style.add("TEXTCOLOR", (-1, r_i), (-1, r_i), colors.HexColor("#B45309"))
            data_style.add("FONTNAME", (-1, r_i), (-1, r_i), "Helvetica-Bold")
        elif st_lbl == "Charging":
            data_style.add("TEXTCOLOR", (-1, r_i), (-1, r_i), colors.HexColor("#047857"))
            data_style.add("FONTNAME", (-1, r_i), (-1, r_i), "Helvetica-Bold")
    data_tbl.setStyle(data_style)
    story.append(data_tbl)

    def _draw_footer(canvas, doc_obj):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor("#64748B"))
        canvas.drawString(margin, 20, "VolTwin | SESS - Solar Energy Storage System")
        canvas.drawRightString(A4[0] - margin, 20, f"Page {doc_obj.page}")
        canvas.restoreState()

    doc.build(story, onFirstPage=_draw_footer, onLaterPages=_draw_footer)
    return buf.getvalue()
