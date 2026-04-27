# Project Name

This file shows TODO format and agent workflow conventions.

---
### Subject Title
Subject description here.  
Not task; domain label for related work.

- [ ] Task 1 #agent:med
Details of Task 1.  
    - [x] Subtask 1 of Task 1 #agent:min
    - [x] Subtask 2 of Task 1 #agent:med

- [x] Task 2 #human
Details of Task 2.  
    - [x] Subtask 1 of Task 2 #human
    - [ ] Subtask 2 of Task 2 #human
    ```text #details
    Details for Subtask 2 of Task 2.
    Can include implementation notes.
    Can reference code blocks below with name like #example_01.
    ```
    ```python #details
    # example_01
    GLOBAL = False

    def example_test():
        print("This is example of code block for subtask 2")
        if GLOBAL:
            print("We can attach code to TODO items")

    if __name__ == "__main__":
        GLOBAL = True
        example_test()
    ```

- [ ] Task 3 #open
Details of Task 3.  
    - [ ] Subtask 1 of Task 3 #open
    - [ ] Subtask 2 of Task 3 #open
    - [ ] Subtask 3 of Task 3 #agent:high
    ```text subtask 3
    Details for Subtask 3 of Task 3.
    ```
    - [ ] Subtask 4 of Task 3 #open
    - [ ] Subtask 5 of Task 3 #open

---
### Subject Title 2
Another subject area.

- [ ] Task A #agent:low
Parent task owned by agent with low thinking.
    - [ ] Subtask A1 #agent:low #active
    - [ ] Subtask A2 #human
    - [ ] Subtask A3 #open

## Tag rules

- `#agent:min` `#agent:low` `#agent:med` `#agent:high` = agent owner + thinking level
- `#human` = human owner
- `#open` = unassigned
- `#active` = current selected work item

## Intended command flow

- `/todo-show` inspect open items
- `/todo-active` show current active item
- `/todo-pick` choose active item
- `/todo-next` auto-pick first open `#agent:*` or `#open` item
- `/todo-assign` assign active item to `human`, `open`, or `agent:<level>`
- `/todo-done` mark active item done
- `/todo-clear` clear active marker
- active `#agent:*` item sets pi thinking level automatically before each agent run
- after each changed agent turn, extension commits and pushes on `dev-pi-agent`
