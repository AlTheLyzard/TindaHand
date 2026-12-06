import { useState } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { Button, IconButton } from './button';
import { MotionPressable } from './motion-pressable';
import { MotionSurface, MotionText } from './motion-content';
import { PosIcon } from '@/components/pos/pos-icon';
import tokens from '@/constants/design-tokens.json';
import { formatCalendarDate, validCalendarDate } from '@/utils/date';
import { calendarDays, DEFAULT_CALENDAR_RANGE, inclusiveCalendarDays, localToday, moveCalendarMonth, selectCalendarRange, type CalendarSelection } from '@/utils/calendar';

type CalendarView = 'day' | 'month' | 'year';
type CalendarProps = {
  selection: CalendarSelection; mode: 'single' | 'range'; month: string; onMonth: (month: string) => void;
  onSelect: (date: string) => void; minDate?: string; maxDate?: string; helperText?: string; showFooter?: boolean; compact?: boolean;
};

const MONTHS = [
  { short: 'Jan', long: 'January' }, { short: 'Feb', long: 'February' }, { short: 'Mar', long: 'March' },
  { short: 'Apr', long: 'April' }, { short: 'May', long: 'May' }, { short: 'Jun', long: 'June' },
  { short: 'Jul', long: 'July' }, { short: 'Aug', long: 'August' }, { short: 'Sep', long: 'September' },
  { short: 'Oct', long: 'October' }, { short: 'Nov', long: 'November' }, { short: 'Dec', long: 'December' },
] as const;

function yearText(year: number) {
  return String(year).padStart(4, '0');
}

function nearestAllowedMonth(month: string, minDate: string, maxDate: string) {
  const candidate = /^\d{4}-\d{2}$/.test(month) && validCalendarDate(`${month}-01`) ? month : localToday().slice(0, 7);
  const minMonth = minDate.slice(0, 7);
  const maxMonth = maxDate.slice(0, 7);
  return candidate < minMonth ? minMonth : candidate > maxMonth ? maxMonth : candidate;
}

function monthIsAllowed(month: string, minDate: string, maxDate: string) {
  return month >= minDate.slice(0, 7) && month <= maxDate.slice(0, 7);
}

function monthForYear(year: number, currentMonth: number, minDate: string, maxDate: string) {
  const candidate = `${yearText(year)}-${String(currentMonth).padStart(2, '0')}`;
  return nearestAllowedMonth(candidate, minDate, maxDate);
}

function sixWeekDays(month: string) {
  const dates = calendarDays(month);
  if (!dates.length) return dates;
  const last = new Date(`${dates[dates.length - 1]}T12:00:00Z`);
  while (dates.length < 42) {
    last.setUTCDate(last.getUTCDate() + 1);
    dates.push(last.toISOString().slice(0, 10));
  }
  return dates.slice(0, 42);
}

/** Shared calendar surface. Callers own draft/commit boundaries and contextual actions. */
export function DateCalendar({ selection, mode, month, onMonth, onSelect, minDate = DEFAULT_CALENDAR_RANGE.minDate,
  maxDate = DEFAULT_CALENDAR_RANGE.maxDate, helperText, showFooter = true, compact = false }: CalendarProps) {
  const count = inclusiveCalendarDays(selection);
  const { fontScale } = useWindowDimensions();
  const [gridWidth, setGridWidth] = useState(0);
  const [weekdayHeight, setWeekdayHeight] = useState(14);
  const [view, setView] = useState<CalendarView>('day');

  const daySize = compact
    ? Math.min(Math.max(30, Math.ceil(20 * fontScale) + 8), gridWidth ? gridWidth / 7 - 2 : 34)
    : Math.min(Math.max(36, Math.ceil(22 * fontScale) + 12), gridWidth ? gridWidth / 7 - 2 : 36);
  const today = localToday();
  const visibleMonth = nearestAllowedMonth(month, minDate, maxDate);
  const visibleYear = Number(visibleMonth.slice(0, 4));
  const minYear = Number(minDate.slice(0, 4));
  const maxYear = Number(maxDate.slice(0, 4));
  const minMonth = minDate.slice(0, 7);
  const maxMonth = maxDate.slice(0, 7);
  const previousMonth = moveCalendarMonth(visibleMonth, -1, minDate, maxDate);
  const nextMonth = moveCalendarMonth(visibleMonth, 1, minDate, maxDate);
  const yearPageStart = minYear + Math.floor((visibleYear - minYear) / 12) * 12;
  const yearPageEnd = Math.min(Number(DEFAULT_CALENDAR_RANGE.maxDate.slice(0, 4)), yearPageStart + 11);
  const yearPage = Array.from({ length: yearPageEnd - yearPageStart + 1 }, (_, index) => yearPageStart + index);
  const paddedYearPage = [...yearPage, ...Array.from({ length: 12 - yearPage.length }, () => null)];
  const dayRowHeight = compact ? 40 : 48;
  const dayRowMargin = compact ? 1 : 2;
  const dayGridHeight = (dayRowHeight + dayRowMargin * 2) * 6;
  const horizontalHitSlop = Math.max(0, (44 - (gridWidth ? gridWidth / 7 : 44)) / 2);
  const dayHitSlop = { top: compact ? 2 : 0, bottom: compact ? 2 : 0, left: horizontalHitSlop, right: horizontalHitSlop };
  const bodyHeight = weekdayHeight + dayGridHeight;
  const rowHeight = bodyHeight / 4;
  const title = new Date(`${visibleMonth}-01T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const selectedDates = [selection.from, selection.to].filter(validCalendarDate);
  const selectedMonths = new Set(selectedDates.map(date => date.slice(0, 7)));
  const selectedYears = new Set(selectedDates.map(date => Number(date.slice(0, 4))));

  function moveYear(step: number) {
    onMonth(monthForYear(visibleYear + step, Number(visibleMonth.slice(5, 7)), minDate, maxDate));
  }

  function openHeaderView() {
    if (view === 'day') setView('month');
    else if (view === 'month') setView('year');
  }

  function renderPeriodCell({ label, accessibilityLabel, selected, indicated, current, disabled, onPress }: {
    label: string | number; accessibilityLabel: string; selected: boolean; indicated: boolean; current: boolean; disabled: boolean; onPress: () => void;
  }) {
    const subtleMarker = (indicated || current) && !selected;
    return <MotionPressable accessibilityRole="button" accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: selected || indicated || current, disabled }} aria-pressed={selected || indicated || current} aria-disabled={disabled} disabled={disabled}
      onPress={onPress} style={{ width: '33.333333%', height: rowHeight, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
      <MotionSurface style={{ width: daySize, height: daySize, borderRadius: daySize / 2, alignItems: 'center', justifyContent: 'center',
        backgroundColor: selected ? tokens.button.primary.default : 'transparent', borderWidth: subtleMarker ? 1 : 0,
        borderColor: tokens.color.accentBase }}>
        <MotionText adjustsFontSizeToFit numberOfLines={1} style={{ width: daySize, height: daySize, lineHeight: daySize, textAlign: 'center',
          textAlignVertical: 'center', includeFontPadding: false, fontFamily: tokens.typography.weights.semibold,
          fontSize: tokens.typography.h3Heading.fontSize, color: selected ? tokens.color.surfaceCard
            : disabled ? tokens.color.textDisabled : subtleMarker ? tokens.color.accentBase : tokens.color.textPrimary }}>{label}</MotionText>
      </MotionSurface>
    </MotionPressable>;
  }

  return <View testID="date-calendar" style={{ borderWidth: 1, borderColor: tokens.color.borderOutline, borderRadius: tokens.radius.surface,
    backgroundColor: tokens.color.surfaceCard, padding: 8, gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <IconButton accessibilityLabel={view === 'day' ? 'Previous month' : view === 'month' ? 'Previous year' : 'Previous 12 years'}
        disabled={view === 'day' ? previousMonth === visibleMonth : view === 'month' ? visibleYear <= minYear : yearPageStart <= minYear}
        onPress={() => view === 'day' ? onMonth(previousMonth) : view === 'month' ? moveYear(-1) : onMonth(monthForYear(yearPageStart - 12, Number(visibleMonth.slice(5, 7)), minDate, maxDate))}
        icon={({ color }) => <View style={{ transform: [{ rotate: '180deg' }] }}><PosIcon name="chevronRight" size={20} color={color} /></View>} />
      {view === 'year'
        ? <Text accessibilityRole="header" style={{ flex: 1, textAlign: 'center', fontFamily: tokens.typography.weights.bold,
          fontSize: tokens.typography.h3Heading.fontSize, color: tokens.color.textPrimary }}>{yearText(yearPageStart)} – {yearText(yearPageEnd)}</Text>
        : <MotionPressable accessibilityRole="button" accessibilityLabel={view === 'day' ? `Select month and year, currently ${title}` : `Select year, currently ${yearText(visibleYear)}`}
          accessibilityState={{ expanded: view !== 'day' }} onPress={openHeaderView} style={{ flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
          <Text accessibilityElementsHidden style={{ textAlign: 'center', fontFamily: tokens.typography.weights.bold,
            fontSize: tokens.typography.h3Heading.fontSize, color: tokens.color.textPrimary }}>{view === 'day' ? title : yearText(visibleYear)}</Text>
          <PosIcon name="chevronDown" size={16} color={tokens.color.brightBlue} />
        </MotionPressable>}
      <IconButton accessibilityLabel={view === 'day' ? 'Next month' : view === 'month' ? 'Next year' : 'Next 12 years'}
        disabled={view === 'day' ? nextMonth === visibleMonth : view === 'month' ? visibleYear >= maxYear : yearPageEnd >= maxYear}
        onPress={() => view === 'day' ? onMonth(nextMonth) : view === 'month' ? moveYear(1) : onMonth(monthForYear(yearPageStart + 12, Number(visibleMonth.slice(5, 7)), minDate, maxDate))}
        icon={({ color }) => <PosIcon name="chevronRight" size={20} color={color} />} />
    </View>

    <View style={{ height: bodyHeight }}>
      {view === 'day' ? <>
        <View onLayout={event => setWeekdayHeight(previous => Math.abs(previous - event.nativeEvent.layout.height) < 0.5 ? previous : event.nativeEvent.layout.height)}
          style={{ flexDirection: 'row', alignItems: 'center' }}>{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <Text key={day}
          style={{ width: `${100 / 7}%`, textAlign: 'center', fontFamily: tokens.typography.weights.semibold, fontSize: tokens.typography.labelNav.fontSize,
            color: tokens.color.textSecondary }}>{day}</Text>)}</View>
        <View onLayout={event => setGridWidth(event.nativeEvent.layout.width)} style={{ height: dayGridHeight, flexDirection: 'row', flexWrap: 'wrap' }}>{sixWeekDays(visibleMonth).map(date => {
          const disabled = !validCalendarDate(date) || date < minDate || date > maxDate;
          const endpoint = date === selection.from || date === selection.to;
          const between = mode === 'range' && !!count && date > selection.from && date < selection.to;
          return <MotionPressable key={date} accessibilityRole="button" accessibilityLabel={`${formatCalendarDate(date)}${date === today ? ', today' : ''}`}
            accessibilityState={{ selected: endpoint || between, disabled }} aria-pressed={endpoint || between} aria-disabled={disabled} hitSlop={dayHitSlop} disabled={disabled}
            onPress={() => onSelect(date)} style={{ width: `${100 / 7}%`, minHeight: dayRowHeight, marginVertical: dayRowMargin, alignItems: 'center',
              justifyContent: 'center', backgroundColor: between ? tokens.color.accentContainer : 'transparent' }}>
            <MotionSurface testID={endpoint ? 'calendar-selected-day' : undefined} style={{ width: daySize, height: daySize, borderRadius: daySize / 2,
              alignItems: 'center', justifyContent: 'center', backgroundColor: endpoint ? tokens.button.primary.default : 'transparent',
              borderWidth: date === today && !endpoint && !between ? 1 : 0, borderColor: tokens.color.accentBase }}>
              <MotionText adjustsFontSizeToFit numberOfLines={1} style={{ width: daySize, height: daySize, lineHeight: daySize, textAlign: 'center',
                textAlignVertical: 'center', includeFontPadding: false, fontFamily: tokens.typography.weights.semibold,
                fontSize: tokens.typography.h3Heading.fontSize, color: endpoint ? tokens.color.surfaceCard : disabled ? tokens.color.textDisabled
                  : date.startsWith(visibleMonth) ? tokens.color.textPrimary : tokens.color.textPlaceholder }}>{Number(date.slice(-2))}</MotionText>
            </MotionSurface>
          </MotionPressable>;
        })}</View>
      </> : view === 'month'
        ? <View style={{ height: bodyHeight, flexDirection: 'row', flexWrap: 'wrap' }}>{MONTHS.map((item, index) => {
          const key = `${yearText(visibleYear)}-${String(index + 1).padStart(2, '0')}`;
          const selected = key === visibleMonth;
          const indicated = selectedMonths.has(key);
          const current = today.slice(0, 7) === key;
          const disabled = !monthIsAllowed(key, minDate, maxDate);
          return <View key={item.short} style={{ width: '33.333333%', height: rowHeight }}>
            {renderPeriodCell({ label: item.short, accessibilityLabel: `${item.long}${selected ? ', currently viewed month' : ''}${indicated ? ', month of selected date' : ''}${current ? ', current month' : ''}`,
              selected, indicated, current, disabled, onPress: () => { onMonth(key); setView('day'); } })}
          </View>;
        })}</View>
        : <View style={{ height: bodyHeight, flexDirection: 'row', flexWrap: 'wrap' }}>{paddedYearPage.map((year, index) => year === null
          ? <View key={`empty-year-${index}`} style={{ width: '33.333333%', height: rowHeight }} />
          : <View key={year} style={{ width: '33.333333%', height: rowHeight }}>{renderPeriodCell({ label: yearText(year),
            accessibilityLabel: `${yearText(year)}${year === visibleYear ? ', currently viewed year' : ''}${selectedYears.has(year) ? ', year of selected date' : ''}${year === Number(today.slice(0, 4)) ? ', current year' : ''}`,
            selected: year === visibleYear, indicated: selectedYears.has(year), current: year === Number(today.slice(0, 4)),
            disabled: `${yearText(year)}-12` < minMonth || `${yearText(year)}-01` > maxMonth,
            onPress: () => { onMonth(monthForYear(year, Number(visibleMonth.slice(5, 7)), minDate, maxDate)); setView('month'); } })}</View>)}
        </View>}
    </View>

    {showFooter && <View style={{ padding: 4, gap: 8 }}>
      <Text accessibilityLiveRegion="polite" style={{ fontFamily: tokens.typography.weights.semibold, fontSize: tokens.typography.labelNav.fontSize,
        color: tokens.button.primary.default }}>{mode === 'single' ? `Selected: ${selection.from ? formatCalendarDate(selection.from) : 'Choose a date'}`
          : `From: ${selection.from ? formatCalendarDate(selection.from) : '—'} → To: ${selection.to ? formatCalendarDate(selection.to) : '—'}${count ? ` · ${count} ${count === 1 ? 'day' : 'days'}` : ''}`}</Text>
      <Text style={{ fontFamily: tokens.typography.weights.regular, fontSize: tokens.typography.microCaption.fontSize, lineHeight: 18,
        color: tokens.color.textSecondary }}>{helperText ?? (mode === 'range' ? 'Choose a start and end date. Both dates are included.' : 'Choose one date, then tap Confirm Date.')}</Text>
    </View>}
  </View>;
}

/** Mount on opening: dismissal never changes the committed field value. */
export function DatePicker({ value, onChange, onClose, minYear = Number(DEFAULT_CALENDAR_RANGE.minDate.slice(0, 4)), minDate = `${String(minYear).padStart(4, '0')}-01-01`,
  maxDate = DEFAULT_CALENDAR_RANGE.maxDate, confirmLabel = 'Confirm Date', helperText }: {
  value: string; onChange: (date: string) => void; onClose: () => void; minYear?: number; minDate?: string; maxDate?: string; confirmLabel?: string; helperText?: string;
}) {
  const [draft, setDraft] = useState(validCalendarDate(value) ? value : '');
  const [month, setMonth] = useState(() => {
    const initial = validCalendarDate(value) ? value : localToday();
    return (initial < minDate ? minDate : initial > maxDate ? maxDate : initial).slice(0, 7);
  });
  return <View style={{ gap: 16 }}>
    <DateCalendar selection={{ from: draft, to: draft }} mode="single" month={month} onMonth={setMonth} onSelect={setDraft} minDate={minDate} maxDate={maxDate}
      helperText={helperText ?? `Choose one date, then tap ${confirmLabel}.`} />
    <Button disabled={!validCalendarDate(draft) || draft < minDate || draft > maxDate} onPress={() => onChange(draft)}>{confirmLabel}</Button>
    <Button variant="secondary" onPress={onClose}>Cancel</Button>
  </View>;
}

export function DateRangePicker({ value, onChange, onClose }: { value: CalendarSelection; onChange: (range: CalendarSelection) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(value);
  const [month, setMonth] = useState((validCalendarDate(value.from) ? value.from : validCalendarDate(value.to) ? value.to : localToday()).slice(0, 7));
  return <View style={{ gap: 16 }}>
    <DateCalendar selection={draft} mode="range" month={month} onMonth={setMonth} onSelect={date => setDraft(previous => selectCalendarRange(previous, date))} />
    <Button disabled={!inclusiveCalendarDays(draft)} onPress={() => onChange(draft)}>Confirm Dates</Button>
    <Button variant="secondary" onPress={onClose}>Cancel</Button>
  </View>;
}
