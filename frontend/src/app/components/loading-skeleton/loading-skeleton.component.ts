import { Component, Input } from '@angular/core';

@Component({
  selector: 'app-loading-skeleton',
  standalone: true,
  template: `
    <p class="loading-label" role="status">{{ label }}</p>
    <div class="skeleton" aria-hidden="true" [class.accounts]="layout === 'accounts'">
      <div class="skeleton-grid">
        @for (card of cards; track card) {
          <div class="skeleton-card">
            <span class="bone title"></span>
            <span class="bone value"></span>
            <span class="bone line"></span>
            @if (layout === 'accounts') {
              <span class="bone line short"></span>
              <span class="bone action"></span>
            }
          </div>
        }
      </div>
      @if (layout === 'dashboard') {
        <div class="skeleton-panel">
          <span class="bone title"></span>
          @for (row of rows; track row) {
            <div class="skeleton-row">
              <span class="bone line"></span><span class="bone action"></span>
            </div>
          }
        </div>
      }
    </div>
  `,
  styleUrl: './loading-skeleton.component.scss',
})
export class LoadingSkeletonComponent {
  @Input() label = 'Loading your workspace…';
  @Input() layout: 'dashboard' | 'accounts' | 'metrics' = 'dashboard';
  readonly cards = [0, 1, 2, 3];
  readonly rows = [0, 1, 2];
}
