import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ThemeService } from '../services/theme.service';

@Component({
  selector: 'app-nav',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './nav.component.html',
  styleUrl: './nav.component.scss',
})
export class NavComponent {
  readonly theme = inject(ThemeService);

  changeTheme(event: Event): void {
    const preference = (event.target as HTMLSelectElement).value;
    if (preference === 'system' || preference === 'light' || preference === 'dark') {
      this.theme.setPreference(preference);
    }
  }
}
