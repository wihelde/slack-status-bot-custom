import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import HolidayModal from '../HolidayModal';
import { IPCService } from '../../services/ipcService';

vi.mock('../../services/ipcService');

describe('HolidayModal', () => {
  const mockOnClose = vi.fn();
  const mockOnSetHoliday = vi.fn().mockResolvedValue(undefined);

  const renderModal = (isOpen = true) => {
    render(
      <HolidayModal
        isOpen={isOpen}
        onClose={mockOnClose}
        onSetHoliday={mockOnSetHoliday}
      />
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.setSystemTime(new Date(2025, 10, 20, 12));
    vi.mocked(IPCService.getStatusConfiguration).mockResolvedValue([]);
  });
  afterEach(() => vi.useRealTimers());

  describe('Modal Display', () => {
    it('should not display when isOpen is false', () => {
      renderModal(false);
      expect(screen.queryByText(/Set Holiday Status/i)).not.toBeInTheDocument();
    });

    it('should display when isOpen is true', () => {
      renderModal();
      expect(screen.getByText(/Set Holiday Status/i)).toBeInTheDocument();
    });

    it('should have date input field', () => {
      renderModal();
      expect(screen.getByLabelText('Last holiday date')).toHaveAttribute('type', 'date');
    });
  });

  describe('Date Input and Preview', () => {
    it('should update preview when date is entered', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-21' } }); // Friday

      await waitFor(() => {
        expect(screen.getByText(/24.11.2025/)).toBeInTheDocument();
      });
    });

    it('should show +3 days for Friday return date', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-21' } }); // Friday

      await waitFor(() => {
        expect(screen.getByText(/24.11.2025/)).toBeInTheDocument();
      });
    });

    it('should show +1 day for non-Friday return date', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-24' } }); // Monday

      await waitFor(() => {
        expect(screen.getByText(/25.11.2025/)).toBeInTheDocument();
      });
    });
  });

  describe('Modal Actions', () => {
    it('should call onClose when Cancel is clicked', async () => {
      renderModal();
      const cancelBtn = screen.getByRole('button', { name: /Cancel/i });
      fireEvent.click(cancelBtn);
      expect(mockOnClose).toHaveBeenCalled();
    });

    it('should call onClose when close button is clicked', async () => {
      renderModal();
      const closeBtn = screen.getByRole('button', { name: 'Close holiday dialog' });
      fireEvent.click(closeBtn);
      expect(mockOnClose).toHaveBeenCalled();
    });

    it('should disable Set Holiday button when no date is entered', () => {
      renderModal();
      const setBtn = screen.getByRole('button', { name: /Set Holiday/i });
      expect(setBtn).toBeDisabled();
    });

    it('should enable Set Holiday button when date is entered', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-21' } });

      const setBtn = screen.getByRole('button', { name: /Set Holiday/i });
      await waitFor(() => {
        expect(setBtn).not.toBeDisabled();
      });
    });

    it('should call onSetHoliday with date when Set Holiday is clicked', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-21' } });

      const setBtn = screen.getByRole('button', { name: /Set Holiday/i });
      await waitFor(() => {
        fireEvent.click(setBtn);
      });

      await waitFor(() => {
        expect(mockOnSetHoliday).toHaveBeenCalledWith('21.11.2025');
      });
    });

    it('should close modal after setting holiday', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-21' } });

      const setBtn = screen.getByRole('button', { name: /Set Holiday/i });
      await waitFor(() => {
        fireEvent.click(setBtn);
      });

      await waitFor(() => {
        expect(mockOnClose).toHaveBeenCalled();
      });
    });
  });

  describe('Keyboard navigation', () => {
    it('focuses the date field without stealing focus on parent rerenders', async () => {
      const { rerender } = render(<HolidayModal isOpen onClose={mockOnClose} onSetHoliday={mockOnSetHoliday} />);
      await act(async () => {});
      expect(screen.getByLabelText('Last holiday date')).toHaveFocus();
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      cancel.focus();
      rerender(<HolidayModal isOpen onClose={() => mockOnClose()} onSetHoliday={mockOnSetHoliday} />);
      expect(cancel).toHaveFocus();
    });

    it('wraps Tab and Shift+Tab around enabled controls', async () => {
      renderModal();
      await act(async () => {});
      const close = screen.getByRole('button', { name: 'Close holiday dialog' });
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      cancel.focus();
      fireEvent.keyDown(cancel, { key: 'Tab' });
      expect(close).toHaveFocus();
      fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
      expect(cancel).toHaveFocus();

      fireEvent.change(screen.getByLabelText('Last holiday date'), { target: { value: '2026-12-24' } });
      const submit = screen.getByRole('button', { name: 'Set Holiday' });
      close.focus();
      fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
      expect(submit).toHaveFocus();
    });

    it('contains focus, closes on Escape and restores the invoking control', async () => {
      const opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
      const { rerender } = render(<HolidayModal isOpen onClose={mockOnClose} onSetHoliday={mockOnSetHoliday} />);
      await act(async () => {});
      opener.focus();
      expect(screen.getByLabelText('Last holiday date')).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(mockOnClose).toHaveBeenCalledOnce();
      rerender(<HolidayModal isOpen={false} onClose={mockOnClose} onSetHoliday={mockOnSetHoliday} />);
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it.each(['submit', 'date'] as const)('keeps keyboard focus inside while saving from the %s control', async (control) => {
      mockOnSetHoliday.mockReturnValueOnce(new Promise<void>(() => {}));
      renderModal();
      await act(async () => {});
      const date = screen.getByLabelText('Last holiday date');
      const submit = screen.getByRole('button', { name: 'Set Holiday' });
      fireEvent.change(date, { target: { value: '2026-12-24' } });
      (control === 'submit' ? submit : date).focus();
      fireEvent.submit(date.closest('form')!);
      expect(date).toBeDisabled();
      expect(submit).toBeDisabled();
      const close = screen.getByRole('button', { name: 'Close holiday dialog' });
      expect(close).toHaveFocus();
      fireEvent.keyDown(close, { key: 'Tab' });
      expect(close).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(mockOnClose).toHaveBeenCalledOnce();
    });
  });

  describe('Error Handling', () => {
    it('rejects a past date and allows today after correction', async () => {
      renderModal();
      const input = screen.getByLabelText('Last holiday date');
      const submit = screen.getByRole('button', { name: 'Set Holiday' });
      expect(input).toHaveAttribute('min', '2025-11-20');

      fireEvent.change(input, { target: { value: '2025-11-19' } });
      expect(screen.getByRole('alert')).toHaveTextContent('The last holiday date must be today or later.');
      expect(submit).toBeDisabled();
      fireEvent.submit(input.closest('form')!);
      expect(mockOnSetHoliday).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: '2025-11-20' } });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      fireEvent.click(submit);
      await waitFor(() => expect(mockOnSetHoliday).toHaveBeenCalledWith('20.11.2025'));
    });

    it('should show an error when setting the selected date fails', async () => {
      mockOnSetHoliday.mockRejectedValueOnce(new Error('Invalid date'));
      renderModal();
      
      const input = screen.getByLabelText('Last holiday date') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2025-11-21' } });
      fireEvent.click(screen.getByRole('button', { name: /Set Holiday/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Invalid date');
      expect(input).toHaveValue('2025-11-21');
      expect(mockOnClose).not.toHaveBeenCalled();
    });
  });
});



