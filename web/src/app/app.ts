import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { installTableTools } from './core/table-tools';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
export class App {
  // Task 37: − / + (minimize) and 🖨 (print this table) icons on every table
  constructor() { installTableTools(); }
}
