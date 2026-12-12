import type { FiberEntryResponse, HealthStatus, MatchMode } from '../shared/types';

interface LobbyProps {
  name: string;
  onNameChange: (name: string) => void;
  health: HealthStatus | null;
  entry: FiberEntryResponse | null;
  entryPaid: boolean;
  loadingEntry: boolean;
  onCreateEntry: () => void;
  onSimulatePay: () => void;
  onJoinMatch: (mode: MatchMode) => void;
}

export function Lobby({ onJoinMatch }: LobbyProps) {
  return (
    <div className="lobby-backdrop">
      <div className="card lobby-card">
        <button className="btn btn-primary" onClick={() => onJoinMatch('free')}>
          Quick Deploy (Free Practice vs Bots / Players)
        </button>
      </div>
    </div>
  );
}
