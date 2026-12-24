import React, { useState, useEffect, useRef } from 'react';
import '../styles/HolidayModal.css';
import { CustomStatusConfig } from '../config/statusConfig';
import { parseHolidayDate } from '../contracts/holidayDate';
import { IPCService } from '../services/ipcService';

interface HolidayModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSetHoliday: (returnDate: string) => Promise<void>;
}

const invalidHolidayDateMessage = 'The last holiday date must be today or later.';

/** Format the preview from the calendar date that passed validation. */
function formatHolidayPreview(lastHolidayDate: Date, message: string): string {
  const weekday = lastHolidayDate.getDay();
  const daysUntilBack = weekday === 5 ? 3 : weekday === 6 ? 2 : 1;
  const backDate = new Date(lastHolidayDate);
  backDate.setDate(backDate.getDate() + daysUntilBack);
  const formattedDate = backDate.toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return `${message} (back on ${formattedDate})`;
}

/** Read the current controls so loading/disabled states stay out of the tab loop. */
function getDialogControls(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], [tabindex]'
  )).filter(control => control.tabIndex >= 0 && !control.matches(':disabled') &&
    !control.closest('[hidden], [inert]') &&
    getComputedStyle(control).display !== 'none' &&
    getComputedStyle(control).visibility !== 'hidden');
}

const HolidayModal: React.FC<HolidayModalProps> = ({ isOpen, onClose, onSetHoliday }) => {
  const [returnDate, setReturnDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [holidayConfig, setHolidayConfig] = useState<CustomStatusConfig | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const today = new Date();
  const minDate = [
    today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0'),
  ].join('-');
  const holidayDate = returnDate.split('-').reverse().join('.');
  const parsedDate = parseHolidayDate(holidayDate);
  const dateError = returnDate && !parsedDate ? invalidHolidayDateMessage : '';

  // Keep background controls out of keyboard navigation and return to the opener.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return;
    const previousFocus = document.activeElement;
    const focusInside = () => {
      (dialog.querySelector<HTMLInputElement>('input:not(:disabled)') ??
        getDialogControls(dialog)[0] ?? dialog).focus();
    };
    const containFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusInside();
    };
    focusInside();
    document.addEventListener('focusin', containFocus);
    return () => {
      document.removeEventListener('focusin', containFocus);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [isOpen]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Tab' && dialogRef.current) {
      const controls = getDialogControls(dialogRef.current);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || (event.shiftKey ? document.activeElement === first : document.activeElement === last) ||
        !controls.some(control => control === document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last ?? dialogRef.current : first ?? dialogRef.current).focus();
      }
    }
  };

  // Load the holiday configuration on component mount
  useEffect(() => {
    const loadHolidayConfig = async () => {
      try {
        const config = await IPCService.getStatusConfiguration();
        if (config) {
          const holiday = config.find((s: CustomStatusConfig) => s.id === 'holiday');
          setHolidayConfig(holiday || null);
        }
      } catch (err) {
        console.error('Failed to load holiday config:', err);
      }
    };

    if (isOpen) {
      loadHolidayConfig();
    }
  }, [isOpen]);

  const previewText = parsedDate ? formatHolidayPreview(parsedDate, holidayConfig?.message || 'strong vacationing') : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!returnDate) {
      setError('Select the last holiday date.');
      return;
    }

    if (!parseHolidayDate(holidayDate)) {
      setError(invalidHolidayDateMessage);
      return;
    }

    try {
      setError('');
      // Move focus before disabling controls; Chromium otherwise blurs to the body.
      closeButtonRef.current?.focus();
      setLoading(true);
      await onSetHoliday(holidayDate);
      setReturnDate('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set holiday status');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="holiday-dialog modal-overlay" onClick={onClose}>
      <div ref={dialogRef} tabIndex={-1} onKeyDown={handleKeyDown}
        className="modal-content" role="dialog" aria-modal="true" aria-labelledby="holiday-dialog-title"
        onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="holiday-dialog-title">🏖️ Set Holiday Status</h2>
          <button ref={closeButtonRef} className="modal-close" aria-label="Close holiday dialog" onClick={onClose}>×</button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="holiday-form-group">
            <label htmlFor="returnDate">Last holiday date</label>
            <input
              id="returnDate"
              type="date"
              min={minDate}
              value={returnDate}
              onChange={(e) => {
                setReturnDate(e.target.value);
                setError('');
              }}
              className="date-input"
              aria-invalid={dateError ? true : undefined}
              aria-describedby={dateError ? 'holiday-date-error' : 'holiday-date-help'}
              disabled={loading}
            />
            <small id="holiday-date-help" className="help-text">
              The status expires after this date.
            </small>
            {dateError && <div id="holiday-date-error" className="holiday-error-message" role="alert">{dateError}</div>}
          </div>

          {previewText && (
            <div className="preview">
              <div className="preview-label">Preview:</div>
              <div className="preview-text">
                <span className="emoji">🏖️</span>
                <span>{previewText}</span>
              </div>
            </div>
          )}

          {error && !dateError && <div className="holiday-error-message" role="alert">{error}</div>}

          <div className="modal-actions">
            <button
              type="button"
              className="btn cancel-btn"
              onClick={onClose}
              disabled={loading}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn set-btn"
              disabled={loading || !returnDate || !!dateError}
            >
              {loading ? 'Setting...' : 'Set Holiday'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default HolidayModal;
