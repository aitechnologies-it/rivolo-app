import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceStore } from '../../lib/workspaceRuntime'
import WorkspacesSection from './WorkspacesSection'

const updatePersonalColor = vi.fn(async () => undefined)

beforeEach(() => {
  updatePersonalColor.mockClear()
  useWorkspaceStore.setState({
    status: 'ready',
    registry: null,
    view: 'personal',
    activeId: 'legacy',
    switching: false,
    updatePersonalColor,
  })
})

const view = (role: 'personal' | 'team' | null) => (
  <MemoryRouter>
    <WorkspacesSection role={role} refreshKey="">
      <p>Sync controls</p>
    </WorkspacesSection>
  </MemoryRouter>
)

it('opens a workspace overview without changing the timeline', () => {
  render(view(null))
  const team = screen.getByRole('link', { name: /^Team/ })
  expect(team).toHaveAttribute('href', '/settings?workspace=team')
  fireEvent.click(team)
  expect(useWorkspaceStore.getState().view).toBe('personal')
  expect(screen.queryByText('Sync controls')).toBeNull()
})

// Team is edited in place while the timeline keeps showing Personal; the
// timeline's own chooser is the only switch.
it('exposes the selected notebook controls while the timeline shows the other', () => {
  render(view('team'))
  expect(screen.getByText('Sync controls')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Switch to/ })).toBeNull()
  expect(screen.getByRole('link', { name: /^Team/ })).toHaveAttribute('aria-current', 'true')
  expect(screen.getByRole('link', { name: /^Personal/ })).not.toHaveAttribute('aria-current')
  expect(screen.queryByText('Current timeline')).not.toBeInTheDocument()
  expect(useWorkspaceStore.getState().view).toBe('personal')
})

it('shows controls for the open notebook and saves the Personal colour', async () => {
  render(view('personal'))
  expect(screen.getByText('Sync controls')).toBeInTheDocument()
  const color = screen.getByRole('button', { name: /^Change Personal color/ })
  expect(screen.queryByRole('radio', { name: 'Green' })).toBeNull()
  fireEvent.click(color)
  expect(screen.getByRole('radio', { name: 'Green' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Purple' }))
  await waitFor(() => expect(updatePersonalColor).toHaveBeenCalledWith('purple'))
  fireEvent.keyDown(screen.getByRole('radio', { name: 'Purple' }), { key: 'Escape' })
  expect(color).toHaveFocus()
  expect(color).toHaveAttribute('aria-expanded', 'false')
})
