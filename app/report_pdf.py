"""PDF-отчёты на чистом Python (reportlab), без wkhtmltopdf и браузеров.

Кириллица обеспечивается шрифтом DejaVu Sans, который лежит в репозитории:
app/static/fonts/DejaVuSans.ttf (свободная лицензия Bitstream Vera / DejaVu).
"""
import os
from datetime import datetime

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

FONTS_DIR = os.path.join(os.path.dirname(__file__), "static", "fonts")
_FONTS_READY = False


def _register_fonts() -> None:
    global _FONTS_READY
    if _FONTS_READY:
        return
    regular = os.path.join(FONTS_DIR, "DejaVuSans.ttf")
    bold = os.path.join(FONTS_DIR, "DejaVuSans-Bold.ttf")
    if os.path.exists(regular):
        pdfmetrics.registerFont(TTFont("DejaVu", regular))
    if os.path.exists(bold):
        pdfmetrics.registerFont(TTFont("DejaVu-Bold", bold))
    _FONTS_READY = True


def _styles():
    _register_fonts()
    base = getSampleStyleSheet()
    title = ParagraphStyle("title_ru", parent=base["Title"], fontName="DejaVu-Bold",
                           fontSize=15, alignment=TA_CENTER, spaceAfter=4)
    subtitle = ParagraphStyle("subtitle_ru", parent=base["Normal"], fontName="DejaVu",
                              fontSize=10, alignment=TA_CENTER, spaceAfter=8,
                              textColor=colors.HexColor("#444444"))
    normal = ParagraphStyle("normal_ru", parent=base["Normal"], fontName="DejaVu", fontSize=9)
    small = ParagraphStyle("small_ru", parent=base["Normal"], fontName="DejaVu", fontSize=8)
    return title, subtitle, normal, small


def _doc(buffer, landscape_mode: bool):
    pagesize = landscape(A4) if landscape_mode else A4
    return SimpleDocTemplate(
        buffer, pagesize=pagesize,
        leftMargin=12 * mm, rightMargin=12 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
        title="Отчёт", author="Журнал частного учителя",
    )


def _table(data, col_widths=None, landscape_mode=False):
    style = TableStyle([
        ("FONTNAME", (0, 0), (-1, -1), "DejaVu"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("FONTNAME", (0, 0), (-1, 0), "DejaVu-Bold"),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e9eef7")),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#b9c2d0")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f7f9fc")]),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ])
    table = Table(data, colWidths=col_widths, repeatRows=1)
    table.setStyle(style)
    return table


def _fmt_date(value) -> str:
    if isinstance(value, datetime):
        return value.strftime("%d.%m.%Y")
    text = str(value or "")
    return text[:10].split("-")[::-1] and ".".join(text[:10].split("-")[::-1]) or ""


def _fmt_dt(value) -> str:
    if isinstance(value, datetime):
        return value.strftime("%d.%m.%Y %H:%M")
    text = str(value or "").replace("Z", "")
    if not text:
        return ""
    try:
        dt = datetime.fromisoformat(text)
        return dt.strftime("%d.%m.%Y %H:%M")
    except ValueError:
        return text


# ---------------------------------------------------------------------------
# Расписание
# ---------------------------------------------------------------------------

def schedule_pdf(rows: list[dict], meta: dict, landscape_mode: bool = True) -> bytes:
    """rows: {date, time, type, title, subject, status, place}"""
    import io
    buffer = io.BytesIO()
    title_style, subtitle_style, normal_style, small_style = _styles()
    doc = _doc(buffer, landscape_mode)
    story = [
        Paragraph(meta.get("title", "Расписание занятий"), title_style),
        Paragraph(meta.get("subtitle", ""), subtitle_style),
    ]
    data = [["Дата", "Время", "Тип", "Ученик / группа", "Тема", "Статус", "Место"]]
    for r in rows:
        data.append([
            r.get("date", ""), r.get("time", ""), r.get("type", ""), r.get("title", ""),
            Paragraph(str(r.get("subject", "")), small_style), r.get("status", ""),
            r.get("place", ""),
        ])
    widths = [24 * mm, 22 * mm, 22 * mm, 48 * mm, 45 * mm, 32 * mm, 30 * mm]
    if not landscape_mode:
        widths = [w * 0.72 for w in widths]
    story.append(_table(data, widths, landscape_mode))
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph(meta.get("footer", ""), small_style))
    doc.build(story)
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# Статистика оплат
# ---------------------------------------------------------------------------

def payments_summary_pdf(rows: list[dict], meta: dict) -> bytes:
    """rows: {student, paid_lessons, conducted, remaining, debt, amount}"""
    import io
    buffer = io.BytesIO()
    title_style, subtitle_style, normal_style, small_style = _styles()
    doc = _doc(buffer, True)
    story = [
        Paragraph(meta.get("title", "Статистика оплат"), title_style),
        Paragraph(meta.get("subtitle", ""), subtitle_style),
    ]
    data = [["Ученик", "Оплачено занятий", "Проведено", "Остаток", "Долг", "Сумма оплат"]]
    totals = [0, 0, 0, 0, 0.0]
    for r in rows:
        data.append([r.get("student", ""), r.get("paid_lessons", 0), r.get("conducted", 0),
                     r.get("remaining", 0), r.get("debt", 0), f'{r.get("amount", 0):.2f}'])
        totals[0] += r.get("paid_lessons", 0)
        totals[1] += r.get("conducted", 0)
        totals[2] += r.get("remaining", 0)
        totals[3] += r.get("debt", 0)
        totals[4] += float(r.get("amount", 0))
    data.append(["Итого", totals[0], totals[1], totals[2], totals[3], f"{totals[4]:.2f}"])
    story.append(_table(data, [60 * mm, 32 * mm, 28 * mm, 28 * mm, 24 * mm, 32 * mm]))
    story.append(Spacer(1, 5 * mm))
    story.append(Paragraph(meta.get("footer", ""), small_style))
    doc.build(story)
    return buffer.getvalue()


def student_report_pdf(student: dict, payments: list[dict], lessons: list[dict],
                       balance: dict, meta: dict, landscape_mode: bool = False) -> bytes:
    """Детальный отчёт по ученику / отчёт для родителей (одна страница)."""
    import io
    buffer = io.BytesIO()
    title_style, subtitle_style, normal_style, small_style = _styles()
    doc = _doc(buffer, landscape_mode)
    currency = meta.get("currency", "₽")
    story = [
        Paragraph(meta.get("title", "Отчёт по ученику"), title_style),
        Paragraph(f'{student.get("full_name", "")} · {meta.get("subtitle", "")}', subtitle_style),
    ]

    story.append(Paragraph("<b>Информация об оплатах</b>", normal_style))
    pay_rows = [["Дата", "Сумма", "Занятий", "Способ оплаты", "Комментарий"]]
    for p in payments:
        pay_rows.append([_fmt_dt(p.get("paid_at")), f'{p.get("amount", 0)} {currency}',
                         p.get("lessons_count", 0), p.get("method", ""), p.get("comment", "")])
    if len(pay_rows) == 1:
        pay_rows.append(["—", "—", "—", "нет оплат за период", "—"])
    story.append(_table(pay_rows, [28 * mm, 30 * mm, 20 * mm, 35 * mm, 55 * mm]))
    story.append(Spacer(1, 4 * mm))

    story.append(Paragraph("<b>Проведённые занятия</b>", normal_style))
    les_rows = [["Дата", "Время", "Тема", "Статус", "Списано"]]
    for l in lessons:
        les_rows.append([_fmt_dt(l.get("start_at"))[:10],
                         _fmt_dt(l.get("start_at"))[11:] + "–" + _fmt_dt(l.get("end_at"))[11:],
                         l.get("subject", "") or "—", l.get("status", ""),
                         "да" if l.get("charged") else "нет"])
    if len(les_rows) == 1:
        les_rows.append(["—", "—", "нет занятий за период", "—", "—"])
    story.append(_table(les_rows, [28 * mm, 30 * mm, 65 * mm, 35 * mm, 20 * mm]))
    story.append(Spacer(1, 5 * mm))

    summary = (f'Оплачено занятий: <b>{balance.get("paid_lessons", 0)}</b> · '
               f'Проведено: <b>{balance.get("conducted", 0)}</b> · '
               f'Осталось оплаченных: <b>{balance.get("remaining", 0)}</b>')
    if balance.get("debt"):
        summary += f' · <b>Задолженность: {balance.get("debt")} зан.</b>'
    story.append(Paragraph(summary, normal_style))
    if balance.get("paid_amount"):
        story.append(Paragraph(f'Сумма оплат за период: {balance.get("paid_amount")} {currency}',
                               normal_style))
    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph(meta.get("footer", ""), small_style))
    doc.build(story)
    return buffer.getvalue()