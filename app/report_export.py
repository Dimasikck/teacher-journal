"""Экспорт CSV и XLSX (только чистый Python: openpyxl + csv).

CSV кодируется в UTF-8 с BOM (utf-8-sig), чтобы корректно открывался в Excel.
"""
import csv
import io


def csv_bytes(headers: list[str], rows: list[list]) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";")
    writer.writerow(headers)
    for row in rows:
        writer.writerow(["" if v is None else v for v in row])
    return buffer.getvalue().encode("utf-8-sig")


def xlsx_bytes(headers: list[str], rows: list[list], title: str = "Отчёт") -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = title[:30] or "Отчёт"
    header_font = Font(bold=True)
    fill = PatternFill("solid", fgColor="E9EEF7")

    ws.append(headers)
    for cell in ws[1]:
        cell.font = header_font
        cell.fill = fill
        cell.alignment = Alignment(vertical="center")
    for row in rows:
        ws.append(["" if v is None else v for v in row])

    for index, header in enumerate(headers, start=1):
        max_len = max([len(str(header))] + [len(str(r[index - 1] or "")) for r in rows] or [10])
        ws.column_dimensions[get_column_letter(index)].width = min(max_len + 3, 60)
    ws.freeze_panes = "A2"

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()